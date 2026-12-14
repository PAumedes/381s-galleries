import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { testMigrations } from "./support/d1";

const all = testMigrations();
const idx = all.findIndex((m) => m.name.startsWith("0027_"));
const run = (s: string, ...b: unknown[]) =>
  env.DB.prepare(s)
    .bind(...b)
    .run();
const triggers = async () =>
  (
    await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name",
    ).all<{ name: string }>()
  ).results.map((r) => r.name);

describe("migration 0027_client_logo (T6.61)", () => {
  it("is named 0027_client_logo.sql, after the earlier migrations (later ones may follow)", () => {
    expect(all[idx]?.name).toBe("0027_client_logo.sql");
    expect(all[idx - 1]?.name).toMatch(/^002[56]_/);
    expect(all.length).toBeGreaterThan(idx);
  });

  it("existing clients keep every column and get no logo; every trigger survives", async () => {
    await applyD1Migrations(env.DB, all.slice(0, idx));
    await run("INSERT INTO clients (id, slug, name) VALUES ('c0', 'old', 'N')");
    const before = await triggers();
    expect(before).toContain("clients_pin_epoch");
    // Up to this migration only (0029 rewrites the triggers, see migration-0029.test.ts).
    await applyD1Migrations(env.DB, all.slice(0, idx + 1));
    const c = await env.DB.prepare(
      "SELECT slug, name, pin_hash, pin_epoch, logo_type, logo_v FROM clients WHERE id = 'c0'",
    ).first();
    expect(c).toEqual({
      slug: "old",
      name: "N",
      pin_hash: null,
      pin_epoch: 0,
      logo_type: null,
      logo_v: null,
    });
    expect(await triggers()).toEqual(before);
  });

  it("the slug-namespace triggers and the pin_epoch trigger still work", async () => {
    await applyD1Migrations(env.DB, all);
    await run("DELETE FROM clients");
    await run(
      "INSERT INTO clients (tenant_id, id, slug, name) VALUES ('00000000-0000-4000-8000-000000000001', 'c1', 'acme', 'N')",
    );
    await run("UPDATE clients SET pin_hash = 'x' WHERE id = 'c1'");
    const e = await env.DB.prepare(
      "SELECT pin_epoch n FROM clients WHERE id = 'c1'",
    ).first<{ n: number }>();
    expect(e!.n).toBe(1);
    await run(
      "INSERT INTO galleries (tenant_id, id, drive_folder_id, slug, title) VALUES ('00000000-0000-4000-8000-000000000001', 'g1', 'f1', 'boda', 'B')",
    );
    await expect(
      run(
        "INSERT INTO clients (tenant_id, id, slug, name) VALUES ('00000000-0000-4000-8000-000000000001', 'c2', 'boda', 'N')",
      ),
    ).rejects.toThrow();
    await run("DELETE FROM galleries");
    await run("DELETE FROM clients");
  });

  it("a logo is one version + type pair on the client row; deleting the client deletes it", async () => {
    await applyD1Migrations(env.DB, all);
    await run("DELETE FROM clients");
    await run(
      "INSERT INTO clients (tenant_id, id, slug, name, logo_type, logo_v) VALUES ('00000000-0000-4000-8000-000000000001', 'c1', 'acme', 'N', 'image/png', '0123456789abcdef')",
    );
    await run("DELETE FROM clients WHERE id = 'c1'");
    const n = await env.DB.prepare("SELECT COUNT(*) n FROM clients").first<{
      n: number;
    }>();
    expect(n!.n).toBe(0);
  });
});
