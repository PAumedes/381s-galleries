import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { TENANT_1_ID as T1 } from "../../app/lib/constants";
import { getStudioName } from "../../app/lib/server/admin";
import { putTenantSetting, SETTINGS_KEYS } from "../../app/lib/server/settings";
import { migrateDb, resetTables } from "../support/d1";

const T2 = "00000000-0000-4000-8000-000000000002";
// Production's wrangler.jsonc sets STUDIO_NAME to tenant #1's brand.
const e = { ...env, STUDIO_NAME: "381 Studios" } as Env;

beforeAll(async () => {
  await migrateDb();
  await env.DB.prepare("DROP INDEX IF EXISTS settings_key_idx").run();
  await env.DB.prepare(
    "INSERT OR IGNORE INTO tenants (id, subdomain, name, timezone, locale) VALUES (?1, 'dos', 'Dos', 'UTC', 'es')",
  )
    .bind(T2)
    .run();
});
beforeEach(() => resetTables("settings"));

describe("T7.2h adversary: studio name of a tenant without its own setting", () => {
  it("tenant B with no studio_name row does not show tenant #1's env brand", async () => {
    await putTenantSetting(e, T1, SETTINGS_KEYS.studioName, "A Studio");
    const name = await getStudioName(e, T2);
    expect(name).not.toBe("381 Studios");
  });

  it("the per-request cache is keyed by request only: B's lookup on A's request returns A's name", async () => {
    await putTenantSetting(e, T1, SETTINGS_KEYS.studioName, "Name A");
    await putTenantSetting(e, T2, SETTINGS_KEYS.studioName, "Name B");
    const req = new Request("http://localhost/x");
    expect(await getStudioName(e, T1, req)).toBe("Name A");
    expect(await getStudioName(e, T2, req)).toBe("Name B");
  });
});
