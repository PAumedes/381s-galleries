import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { TENANT_1_ID } from "../../app/lib/constants";
import { wizardData } from "../../app/lib/server/admin-wizard";
import wizardRoute from "../../app/routes/admin.empezar.tsx?raw";
import { migrateDb, resetTables } from "../support/d1";

/**
 * T7.2c adversary: the wizard (`/admin/empezar` loader) still reads every
 * tenant's galleries and clients. Tenant B's admin sees A's gallery titles,
 * ids, public URL, client names and the client count, and the step states are
 * computed from A's data (B's wizard skips "create a client").
 */
const T1 = TENANT_1_ID;
const T2 = "00000000-0000-4000-8000-000000000002";
const e = { ...env, DRIVE_MODE: "mock", ALLOW_DEV_ADMIN: "1" } as Env;
const run = (s: string, ...b: unknown[]) =>
  env.DB.prepare(s)
    .bind(...b)
    .run();

beforeAll(async () => {
  await migrateDb();
  await run(
    "INSERT OR IGNORE INTO tenants (id, subdomain, name, timezone, locale) VALUES (?1, 'dos', 'Dos', 'UTC', 'es')",
    T2,
  );
});
beforeEach(async () => {
  await resetTables("photos", "galleries", "clients", "settings");
  await run(
    "INSERT INTO clients (id, slug, name, tenant_id) VALUES ('ca','acme-secret','Acme Secret',?1)",
    T1,
  );
  await run(
    "INSERT INTO galleries (id, drive_folder_id, slug, title, status, client_id, tenant_id) VALUES ('ga','fa','boda-a','Boda A Secreta','published','ca',?1)",
    T1,
  );
});

describe("T7.2c wizard reads only the caller's tenant", () => {
  it("tenant B (no data) sees nothing of tenant A", async () => {
    const d = await wizardData(
      new Request("http://localhost/admin/empezar"),
      e,
      T2 as never,
    );
    const json = JSON.stringify(d);
    expect(json).not.toContain("Boda A Secreta");
    expect(json).not.toContain("Acme Secret");
    expect(json).not.toContain("boda-a");
    expect(d.clients).toBe(0);
    expect(d.galleries.count).toBe(0);
    expect(d.target).toBeNull();
  });

  it("the route passes the request's tenant to the loader", () => {
    expect(wizardRoute).toMatch(
      /loader\([^)]*context[^)]*\)[\s\S]{0,200}tenantContext/,
    );
  });
});
