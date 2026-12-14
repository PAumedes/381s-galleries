import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { schema } from "../app/db";
import { TENANT_1_ID as T1 } from "../app/lib/constants";
import {
  enableTenantSqlGuard,
  forPlatform,
  forTenant,
  tenantScopeViolation,
} from "../app/lib/server/tenant-db";
import { migrateDb } from "./support/d1";

/**
 * T7.2z: a statement that goes through `forTenant` and touches a tenant table
 * without naming `tenant_id` throws (in tests: test/support/tenant-sql-guard-setup.ts
 * turns the guard on for every workers test file; production never pays for it).
 */
beforeAll(migrateDb);
afterEach(() => enableTenantSqlGuard(true));

describe("T7.2z tenantScopeViolation (pure)", () => {
  it.each([
    ["SELECT value FROM settings WHERE key = ?1", "tenant"],
    ["SELECT value FROM settings WHERE tenant_id = ?1 AND key = ?2", null],
    ['select "key" from "settings" where "settings"."tenant_id" = ?', null],
    ['select "key", "tenant_id" from "settings"', "tenant"],
    ["DELETE FROM photos WHERE id = ?1", "tenant"],
    ["DELETE FROM photos WHERE tenant_id = ?1 AND id = ?2", null],
    ["UPDATE galleries SET title = ?1 WHERE id = ?2", "tenant"],
    ["UPDATE galleries SET title = ?1 WHERE tenant_id = ?2 AND id = ?3", null],
    ["INSERT INTO favorites (gallery_id) VALUES (?1)", "tenant"],
    ["INSERT INTO favorites (tenant_id, gallery_id) VALUES (?1, ?2)", null],
    ['insert into "photos" ("id", "tenant_id") values (?, ?)', null],
    [
      "SELECT g.id FROM galleries g JOIN photos p ON p.gallery_id = g.id WHERE g.tenant_id = ?1",
      "tenant",
    ],
    [
      "SELECT g.id FROM galleries g JOIN photos p ON p.gallery_id = g.id AND p.tenant_id = g.tenant_id WHERE g.tenant_id = ?1",
      null,
    ],
    [
      "SELECT g.id FROM galleries g LEFT JOIN clients c ON c.id = g.client_id AND c.tenant_id = ?1 WHERE g.tenant_id = ?1",
      null,
    ],
    [
      "SELECT g.id FROM galleries g LEFT JOIN clients c ON c.id = g.client_id AND g.tenant_id = ?1",
      "tenant",
    ],
    [
      "SELECT 1 FROM galleries g WHERE g.tenant_id = ?1 AND EXISTS (SELECT 1 FROM photos p WHERE p.gallery_id = g.id AND p.tenant_id = g.tenant_id)",
      null,
    ],
    ["SELECT 1 FROM settings WHERE (tenant_id = ?1 OR key = ?2)", "tenant"],
    ["INSERT INTO settings VALUES (?1, ?2, ?3)", "tenant"],
    ["REPLACE INTO settings (key, value) VALUES (?1, ?2)", "tenant"],
    [
      "INSERT INTO settings (tenant_id, key, value) VALUES (?1,?2,?3) ON CONFLICT(key) DO NOTHING",
      "tenant",
    ],
    [
      "INSERT INTO settings (tenant_id, key, value) VALUES (?1,?2,?3) ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value WHERE settings.value < ?4",
      null,
    ],
    [
      "WITH n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 3) INSERT INTO photos (tenant_id, id) SELECT ?1, i FROM n",
      null,
    ],
    [
      "SELECT id FROM galleries g JOIN clients c ON c.id = g.client_id",
      "tenant",
    ],
    ["SELECT 1 WHERE EXISTS (SELECT 1 FROM photos WHERE id = ?1)", "tenant"],
    ["SELECT id FROM tenants WHERE subdomain = ?1", null],
    ["SELECT email FROM tenant_admins WHERE tenant_id = ?1", null],
    ["PRAGMA foreign_key_check", null],
  ])("%s", (sql, bad) => {
    const v = tenantScopeViolation(sql);
    if (bad === null) expect(v).toBeNull();
    else expect(v).toMatch(new RegExp(bad));
  });

  it("platform statements may only read the platform tables", () => {
    expect(
      tenantScopeViolation("SELECT id FROM tenants LIMIT 2", []),
    ).toBeNull();
    expect(
      tenantScopeViolation("SELECT * FROM tenant_admins WHERE email = ?1", []),
    ).toBeNull();
    expect(
      tenantScopeViolation(
        "SELECT id, tenant_id FROM photos WHERE id = ?1",
        [],
      ),
    ).toMatch(/platform/);
    expect(
      tenantScopeViolation("SELECT id, tenant_id FROM photos WHERE id = ?1", [
        "photos",
      ]),
    ).toBeNull();
    expect(
      tenantScopeViolation("DELETE FROM photos WHERE id = ?1", ["photos"]),
    ).toMatch(/platform/);
  });
});

describe("T7.2z forTenant refuses an unscoped statement", () => {
  it("prepare throws before the database sees it", () => {
    const t = forTenant(env, T1);
    expect(() =>
      t.prepare("SELECT value FROM settings WHERE key = ?1"),
    ).toThrow(/tenant scope/i);
    expect(() =>
      t.prepare("SELECT value FROM settings WHERE tenant_id = ?1 AND key = ?2"),
    ).not.toThrow();
  });

  it("a batch of prepared statements is checked statement by statement", () => {
    const t = forTenant(env, T1);
    expect(() =>
      t.batch([
        t.prepare("DELETE FROM settings WHERE tenant_id = ?1").bind(T1),
        t.prepare("DELETE FROM photos WHERE id = ?1").bind("x"),
      ]),
    ).toThrow(/tenant scope/i);
  });

  it("a drizzle query without the tenant predicate throws; with it, it runs", async () => {
    const t = forTenant(env, T1);
    await expect(t.db.select().from(schema.settings)).rejects.toThrow(
      /tenant scope/i,
    );
    await expect(
      t.db.delete(schema.photos).where(eq(schema.photos.id, "x")),
    ).rejects.toThrow(/tenant scope/i);
    await expect(
      t.db
        .select()
        .from(schema.settings)
        .where(eq(schema.settings.tenantId, T1)),
    ).resolves.toBeDefined();
  });

  it("the platform tables are readable through forTenant (not tenant data)", async () => {
    await expect(
      forTenant(env, T1)
        .prepare("SELECT id FROM tenants WHERE id = ?1")
        .bind(T1)
        .first(),
    ).resolves.toMatchObject({ id: T1 });
  });

  it("forPlatform reads only the platform tables unless a table is allowed explicitly", async () => {
    expect(() =>
      forPlatform(env).prepare("SELECT id FROM photos WHERE id = ?1"),
    ).toThrow(/platform/i);
    await expect(
      forPlatform(env).prepare("SELECT id FROM tenants LIMIT 2").all(),
    ).resolves.toBeDefined();
    expect(() =>
      forPlatform(env, { crossTenantRead: ["photos"] }).prepare(
        "SELECT id, tenant_id FROM photos WHERE id = ?1",
      ),
    ).not.toThrow();
  });

  it("the guard is off when disabled (production default)", () => {
    enableTenantSqlGuard(false);
    expect(() =>
      forTenant(env, T1).prepare("SELECT value FROM settings WHERE key = ?1"),
    ).not.toThrow();
  });
});
