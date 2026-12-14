import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { TENANT_1_ID } from "../app/lib/server/tenant";
import { migrateDb } from "./support/d1";

/**
 * T7.2a SCHEMA GUARD. Every table of the migrated database must carry
 * `tenant_id TEXT NOT NULL REFERENCES tenants(id)` or be on this explicit list.
 * Adding a table without tenant_id fails here: add the column (and the tenant
 * rule) or justify the exemption in this list, in review.
 */
const EXEMPT: Record<string, string> = {
  tenants:
    "Platform table: the tenant rows themselves (T7.1); resolved from the Host before any tenant is known.",
  tenant_admins:
    "Platform table (T7.1): already keyed by tenant_id (email, tenant_id) with its own FK and ON DELETE CASCADE; it is read to decide WHO may enter a tenant.",
  d1_migrations:
    "Migration bookkeeping of wrangler / applyD1Migrations (not app data).",
  __drizzle_migrations:
    "drizzle migrator bookkeeping (not used on D1, listed for safety).",
};

beforeAll(migrateDb);

const tables = async () =>
  (
    await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name",
    ).all<{ name: string }>()
  ).results.map((r) => r.name);

describe("schema guard (T7.2a): every table is tenant-scoped or explicitly exempt", () => {
  it("every non-exempt table has tenant_id NOT NULL with an FK to tenants(id)", async () => {
    const missing: string[] = [];
    for (const t of await tables()) {
      if (t in EXEMPT) continue;
      const cols = (
        await env.DB.prepare(`PRAGMA table_info(${t})`).all<{
          name: string;
          type: string;
          notnull: number;
        }>()
      ).results;
      const c = cols.find((x) => x.name === "tenant_id");
      const fks = (
        await env.DB.prepare(`PRAGMA foreign_key_list(${t})`).all<{
          table: string;
          from: string;
          to: string;
        }>()
      ).results;
      const ok =
        !!c &&
        c.notnull === 1 &&
        c.type.toUpperCase() === "TEXT" &&
        fks.some(
          (f) =>
            f.table === "tenants" && f.from === "tenant_id" && f.to === "id",
        );
      if (!ok) missing.push(t);
    }
    expect(missing, "tables without a proper tenant_id").toEqual([]);
  });

  it("the exemption list only names platform / bookkeeping tables, each with a reason", () => {
    for (const [t, why] of Object.entries(EXEMPT)) {
      expect(why.length, t).toBeGreaterThan(20);
    }
    expect(Object.keys(EXEMPT).sort()).toEqual(
      [
        "__drizzle_migrations",
        "d1_migrations",
        "tenant_admins",
        "tenants",
      ].sort(),
    );
  });

  it("an exempt name that is not a real table is only allowed for bookkeeping tables", async () => {
    const real = new Set(await tables());
    for (const t of ["tenants", "tenant_admins"])
      expect(real.has(t)).toBe(true);
  });

  it("the guard sees the tenant tables (it is not vacuous)", async () => {
    const t = (await tables()).filter((x) => !(x in EXEMPT));
    expect(t).toEqual(
      expect.arrayContaining([
        "clients",
        "galleries",
        "photos",
        "photo_versions",
        "delivery_rounds",
        "visitors",
        "favorites",
        "photo_approvals",
        "downloads",
        "gallery_views",
        "rate_limits",
        "settings",
        "ignored_folders",
      ]),
    );
    expect(t.length).toBe(13);
  });

  it("settings is keyed by (tenant_id, key)", async () => {
    const pk = (
      await env.DB.prepare("PRAGMA table_info(settings)").all<{
        name: string;
        pk: number;
      }>()
    ).results
      .filter((c) => c.pk > 0)
      .sort((a, b) => a.pk - b.pk)
      .map((c) => c.name);
    expect(pk).toEqual(["tenant_id", "key"]);
  });

  it("there are no views (a view would bypass the tenant rule); any future one must be listed here", async () => {
    const ALLOWED_VIEWS: string[] = [];
    const views = (
      await env.DB.prepare(
        "SELECT name FROM sqlite_master WHERE type='view' ORDER BY name",
      ).all<{ name: string }>()
    ).results.map((r) => r.name);
    expect(views.filter((v) => !ALLOWED_VIEWS.includes(v))).toEqual([]);
  });

  it("no tenant_id column has a DEFAULT (an insert that names no tenant is rejected)", async () => {
    for (const t of (await tables()).filter((x) => !(x in EXEMPT))) {
      const c = (
        await env.DB.prepare(`PRAGMA table_info(${t})`).all<{
          name: string;
          dflt_value: string | null;
        }>()
      ).results.find((x) => x.name === "tenant_id");
      expect(c?.dflt_value, t).toBeNull();
    }
  });

  it("settings_key_idx and rate_limits_key_idx (UNIQUE on key alone) are gone: the same key can live in two tenants", async () => {
    const idx = (
      await env.DB.prepare(
        "SELECT name FROM sqlite_master WHERE type='index' AND name IN ('settings_key_idx','rate_limits_key_idx','galleries_slug_nocase_idx','clients_slug_nocase_idx')",
      ).all<{ name: string }>()
    ).results;
    expect(idx).toEqual([]);
    const T2 = "00000000-0000-4000-8000-0000000000a2";
    await env.DB.prepare(
      "INSERT OR IGNORE INTO tenants (id, subdomain, name, timezone, locale) VALUES (?1, 'guard-two', 'Dos', 'UTC', 'es')",
    )
      .bind(T2)
      .run();
    for (const t of [TENANT_1_ID, T2]) {
      await env.DB.prepare(
        "INSERT INTO settings (tenant_id, key, value) VALUES (?1,'guard-key','v')",
      )
        .bind(t)
        .run();
      await env.DB.prepare(
        "INSERT INTO rate_limits (tenant_id, key, window_start) VALUES (?1,'guard-key','x')",
      )
        .bind(t)
        .run();
    }
    await env.DB.prepare("DELETE FROM settings WHERE key = 'guard-key'").run();
    await env.DB.prepare(
      "DELETE FROM rate_limits WHERE key = 'guard-key'",
    ).run();
    await env.DB.prepare("DELETE FROM tenants WHERE id = ?1").bind(T2).run();
  });
});
