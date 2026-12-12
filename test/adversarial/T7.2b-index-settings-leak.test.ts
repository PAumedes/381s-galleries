import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { TENANT_1_ID } from "../../app/lib/constants";
import { adminIndexData } from "../../app/routes/admin._index";
import { migrateDb, resetTables } from "../support/d1";

/**
 * adminIndexData(request, env, tenantId) scopes the galleries but still reads
 * `settings` WITHOUT tenant (isGoogleConnectedFor, getSetting(drive_root_name),
 * wizardBannerVisible): tenant B's dashboard shows tenant A's Drive state.
 */
const T1 = TENANT_1_ID;
const T2 = "00000000-0000-4000-8000-000000000002";
const e = { ...env, DRIVE_MODE: "mock", ALLOW_DEV_ADMIN: "1" } as Env;
const run = (sql: string, ...b: unknown[]) =>
  env.DB.prepare(sql)
    .bind(...b)
    .run();
beforeAll(async () => {
  await migrateDb();
  await run("DROP INDEX IF EXISTS settings_key_idx");
  await run(
    "INSERT OR IGNORE INTO tenants (id, subdomain, name, timezone, locale) VALUES (?1, 'dos', 'Dos', 'UTC', 'es')",
    T2,
  );
});
beforeEach(async () => {
  await resetTables("photos", "galleries", "clients", "settings");
  await run(
    "INSERT INTO settings (tenant_id, key, value) VALUES (?1, 'drive_root_name', 'Estudio A privado'), (?1, 'google_refresh_token', 'enc')",
    T1,
  );
});

describe("T7.2b admin index of tenant B", () => {
  it("does not show tenant A's Drive root name nor its Google connection", async () => {
    const d = await adminIndexData(
      new Request("http://localhost/admin"),
      e,
      T2,
    );
    expect(d.rootName).toBeNull();
    expect(d.connected).toBe(false);
  });
});
