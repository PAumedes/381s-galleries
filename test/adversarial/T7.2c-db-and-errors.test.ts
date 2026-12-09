import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { TENANT_1_ID } from "../../app/lib/constants";
import { createClient } from "../../app/lib/server/clients";
import { migrateDb, resetTables } from "../support/d1";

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
});

describe("T7.2c adversary", () => {
  it("moving a client row to another tenant while A's galleries point at it is rejected (defense in depth, like galleries_client_tenant_*)", async () => {
    await run(
      "INSERT INTO clients (id, slug, name, tenant_id) VALUES ('ca','acme','Acme',?1)",
      T1,
    );
    await run(
      "INSERT INTO galleries (id, drive_folder_id, slug, title, client_id, tenant_id) VALUES ('ga','fa','boda','B','ca',?1)",
      T1,
    );
    await run("UPDATE clients SET tenant_id = ?1 WHERE id = 'ca'", T2).catch(
      () => null,
    );
    const rows = (
      await env.DB.prepare(
        "SELECT g.tenant_id AS gt, c.tenant_id AS ct FROM galleries g JOIN clients c ON c.id = g.client_id",
      ).all<{ gt: string; ct: string }>()
    ).results;
    // A gallery of one tenant must never point at a client of another.
    expect(rows.filter((r) => r.gt !== r.ct)).toEqual([]);
  });

  it("an FK failure (unknown tenant) is not reported as 'slug taken'", async () => {
    const err = await createClient(e, "ffffffff-0000-4000-8000-000000000009", {
      name: "Nuevo",
    }).catch((x) => x);
    expect(err).toBeInstanceOf(Error);
    expect((err as { code?: string }).code).not.toBe("slugTaken");
  });
});
