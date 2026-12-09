import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { TENANT_1_ID } from "../app/lib/constants";
import { migrateDb, resetTables } from "./support/d1";

/** T7.2c adversary: 0030 `clients_tenant_move` (the client side of the 0029 gallery/client tenant guard). */
const T1 = TENANT_1_ID;
const T2 = "00000000-0000-4000-8000-000000000002";
const run = (s: string, ...b: unknown[]) =>
  env.DB.prepare(s)
    .bind(...b)
    .run();
const tenantOf = async (id: string) =>
  (
    await env.DB.prepare("SELECT tenant_id FROM clients WHERE id = ?1")
      .bind(id)
      .first<{ tenant_id: string }>()
  )?.tenant_id;

beforeAll(async () => {
  await migrateDb();
  await run(
    "INSERT OR IGNORE INTO tenants (id, subdomain, name, timezone, locale) VALUES (?1, 'dos', 'Dos', 'UTC', 'es')",
    T2,
  );
});
beforeEach(async () => {
  await resetTables("photos", "galleries", "clients");
  await run(
    "INSERT INTO clients (id, slug, name, tenant_id) VALUES ('ca', 'acme', 'Acme', ?1), ('cfree', 'free', 'Free', ?1)",
    T1,
  );
  await run(
    "INSERT INTO galleries (id, drive_folder_id, slug, title, client_id, tenant_id) VALUES ('ga', 'fa', 'boda', 'B', 'ca', ?1)",
    T1,
  );
});

describe("migration 0030 clients_tenant_move", () => {
  it("moving a client to another tenant while a gallery of its tenant references it aborts", async () => {
    await expect(
      run("UPDATE clients SET tenant_id = ?1 WHERE id = 'ca'", T2),
    ).rejects.toThrow(/client_tenant_in_use/);
    expect(await tenantOf("ca")).toBe(T1);
  });

  it("a client nobody references can move, and an update that keeps the tenant is fine", async () => {
    await run("UPDATE clients SET tenant_id = ?1 WHERE id = 'cfree'", T2);
    expect(await tenantOf("cfree")).toBe(T2);
    await run(
      "UPDATE clients SET tenant_id = ?1, name = 'X' WHERE id = 'ca'",
      T1,
    );
    await run("UPDATE clients SET name = 'Y' WHERE id = 'ca'");
  });

  it("after the gallery is unassigned the client can move", async () => {
    await run("UPDATE galleries SET client_id = NULL WHERE id = 'ga'");
    await run("UPDATE clients SET tenant_id = ?1 WHERE id = 'ca'", T2);
    expect(await tenantOf("ca")).toBe(T2);
  });

  it("the older triggers are untouched", async () => {
    const names = (
      await env.DB.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'trigger' AND (name LIKE 'galleries_client_tenant_%' OR name = 'clients_pin_epoch' OR name = 'clients_tenant_move') ORDER BY name",
      ).all<{ name: string }>()
    ).results.map((r) => r.name);
    expect(names).toEqual([
      "clients_pin_epoch",
      "clients_tenant_move",
      "galleries_client_tenant_insert",
      "galleries_client_tenant_update",
    ]);
  });
});
