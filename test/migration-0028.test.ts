import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import wranglerRaw from "../wrangler.jsonc?raw";
import { testMigrations } from "./support/d1";
import migrationSql from "../migrations/0028_tenants.sql?raw";
import { RESERVED_SUBDOMAINS } from "../app/lib/server/tenant-host";
import { parseWrangler } from "./support/wrangler-config";

const all = testMigrations();
const idx = all.findIndex((m) => m.name.startsWith("0028_"));
const run = (s: string, ...b: unknown[]) =>
  env.DB.prepare(s)
    .bind(...b)
    .run();
const first = <T>(s: string, ...b: unknown[]) =>
  env.DB.prepare(s)
    .bind(...b)
    .first<T>();
const triggers = async () =>
  (
    await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name",
    ).all<{ name: string }>()
  ).results.map((r) => r.name);
const insertTenant = (over: Record<string, unknown> = {}) => {
  const t = {
    id: crypto.randomUUID(),
    subdomain: `s${crypto.randomUUID().slice(0, 8)}`,
    name: "N",
    timezone: "America/Argentina/Buenos_Aires",
    locale: "es",
    ...over,
  };
  return run(
    "INSERT INTO tenants (id, subdomain, name, timezone, locale, max_galleries, custom_host) VALUES (?, ?, ?, ?, ?, ?, ?)",
    t.id,
    t.subdomain,
    t.name,
    t.timezone,
    t.locale,
    (t as Record<string, unknown>).max_galleries ?? null,
    (t as Record<string, unknown>).custom_host ?? null,
  );
};

describe("migration 0028_tenants (T7.1)", () => {
  it("the reserved list in the subdomain CHECK equals RESERVED_SUBDOMAINS", () => {
    const m = /"tenants_subdomain_check" CHECK\([^\n]*?NOT IN \(([^)]*)\)/.exec(
      migrationSql,
    );
    expect(m).not.toBeNull();
    const inSql = [...m![1].matchAll(/'([^']+)'/g)].map((x) => x[1]).sort();
    expect(inSql).toEqual([...RESERVED_SUBDOMAINS].sort());
  });

  it("is named 0028_tenants.sql, right after 0027", () => {
    expect(all[idx]?.name).toBe("0028_tenants.sql");
    expect(all[idx - 1]?.name).toMatch(/^0027_/);
    expect(all.length).toBeGreaterThan(idx);
  });

  it("keeps every trigger of 0000-0027 and adds none", async () => {
    await applyD1Migrations(env.DB, all.slice(0, idx));
    const before = await triggers();
    expect(before).toContain("clients_pin_epoch");
    // Up to this migration only (0029 rewrites the triggers, see migration-0029.test.ts).
    await applyD1Migrations(env.DB, all.slice(0, idx + 1));
    expect(await triggers()).toEqual(before);
  });

  it("seeds tenant #1 with the fixed id, the studio defaults and the old public host as its custom_host", async () => {
    await applyD1Migrations(env.DB, all);
    const rows = (await env.DB.prepare("SELECT * FROM tenants").all()).results;
    const t1 = rows.find(
      (r) => r.id === "00000000-0000-4000-8000-000000000001",
    );
    const cfg = parseWrangler(wranglerRaw);
    expect(t1).toMatchObject({
      subdomain: "studio",
      name: cfg.vars.STUDIO_NAME,
      timezone: cfg.vars.TIMEZONE,
      locale: "es",
      max_galleries: null,
      // The migration froze the host that PUBLIC_ORIGIN had when it ran. Since
      // the "public address" change PUBLIC_ORIGIN is pato.shots.ar, but the
      // row keeps the old host so the links already shared keep resolving.
      custom_host: "gallery.381studios.ar",
    });
    expect(t1!.created_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    // No admin emails or secrets are copied by a migration.
    expect(
      (await first<{ n: number }>("SELECT COUNT(*) n FROM tenant_admins"))!.n,
    ).toBe(0);
  });

  it.each([
    ["uppercase", "Alice"],
    ["underscore", "a_b"],
    ["dot", "a.b"],
    ["space", "a b"],
    ["empty", ""],
    ["33 chars", "a".repeat(33)],
    ["leading hyphen", "-a"],
    ["trailing hyphen", "a-"],
    ["unicode", "álice"],
  ])("rejects subdomain: %s", async (_n, sub) => {
    await expect(insertTenant({ subdomain: sub })).rejects.toThrow();
  });

  it("accepts 32 chars, digits and inner hyphens", async () => {
    await insertTenant({ subdomain: "a".repeat(32) });
    await insertTenant({ subdomain: "a-1-b" });
  });

  it("subdomain and custom_host are unique", async () => {
    await insertTenant({ subdomain: "dup1", custom_host: "x.example.com" });
    await expect(insertTenant({ subdomain: "dup1" })).rejects.toThrow();
    await expect(
      insertTenant({ subdomain: "dup2", custom_host: "x.example.com" }),
    ).rejects.toThrow();
    // Several tenants without a custom host are fine (NULLs do not collide).
    await insertTenant({ subdomain: "nul1" });
    await insertTenant({ subdomain: "nul2" });
  });

  it("validates locale, max_galleries, name, timezone and custom_host", async () => {
    await expect(insertTenant({ locale: "fr" })).rejects.toThrow();
    await expect(insertTenant({ max_galleries: -1 })).rejects.toThrow();
    await expect(insertTenant({ max_galleries: 1.5 })).rejects.toThrow();
    await expect(insertTenant({ name: "" })).rejects.toThrow();
    await expect(insertTenant({ timezone: "" })).rejects.toThrow();
    await expect(
      insertTenant({ custom_host: "Up.Example.com" }),
    ).rejects.toThrow();
    await expect(
      insertTenant({ custom_host: "a.example.com." }),
    ).rejects.toThrow();
    await expect(
      insertTenant({ custom_host: "a b.example.com" }),
    ).rejects.toThrow();
    await insertTenant({ locale: "en", max_galleries: 0 });
    await insertTenant({ max_galleries: 25 });
  });

  it("tenant_admins: lowercase email, FK to tenants, composite primary key", async () => {
    const id = crypto.randomUUID();
    await insertTenant({ id, subdomain: "adm1" });
    const add = (email: string, tid: string) =>
      run(
        "INSERT INTO tenant_admins (email, tenant_id) VALUES (?, ?)",
        email,
        tid,
      );
    await add("a@b.co", id);
    await expect(add("a@b.co", id)).rejects.toThrow();
    await expect(add("A@b.co", id)).rejects.toThrow();
    await expect(add("", id)).rejects.toThrow();
    await expect(add("x@b.co", "no-such-tenant")).rejects.toThrow();
    // The same person can administer two tenants.
    const id2 = crypto.randomUUID();
    await insertTenant({ id: id2, subdomain: "adm2" });
    await add("a@b.co", id2);
  });

  it("deleting a tenant removes its admin rows", async () => {
    const id = crypto.randomUUID();
    await insertTenant({ id, subdomain: "adm3" });
    await run(
      "INSERT INTO tenant_admins (email, tenant_id) VALUES ('z@z.zz', ?)",
      id,
    );
    await run("DELETE FROM tenants WHERE id = ?", id);
    expect(
      (await first<{ n: number }>(
        "SELECT COUNT(*) n FROM tenant_admins WHERE tenant_id = ?",
        id,
      ))!.n,
    ).toBe(0);
  });
});
