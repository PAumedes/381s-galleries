import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { TENANT_1_ID as T1 } from "../../app/lib/constants";
import {
  getTenantSetting,
  putTenantSetting,
  SETTINGS_KEYS,
} from "../../app/lib/server/settings";
import { dismissWizard } from "../../app/lib/server/admin-wizard/dismiss";
import { disconnectGoogleFor } from "../../app/lib/server/google-token";
import { migrateDb, resetTables } from "../support/d1";

const T2 = "00000000-0000-4000-8000-000000000002";
const e = { ...env, DRIVE_MODE: "mock" } as Env;

// The temporary UNIQUE settings_key_idx (key only) is deliberately KEPT here.
beforeAll(async () => {
  await migrateDb();
  await env.DB.prepare(
    "INSERT OR IGNORE INTO tenants (id, subdomain, name, timezone, locale) VALUES (?1, 'dos', 'Dos', 'UTC', 'es')",
  )
    .bind(T2)
    .run();
});
beforeEach(() => resetTables("settings", "galleries", "photos"));

describe("T7.2h adversary: second tenant with settings_key_idx still present", () => {
  it("tenant #1 alone is unaffected (put/get/overwrite)", async () => {
    await putTenantSetting(e, T1, "k", "1");
    await putTenantSetting(e, T1, "k", "2");
    expect(await getTenantSetting(e, T1, "k")).toBe("2");
  });

  it.skip("Enable in T7.2z: tenant B can store a key tenant #1 already has", async () => {
    await putTenantSetting(e, T1, SETTINGS_KEYS.studioName, "A");
    await putTenantSetting(e, T2, SETTINGS_KEYS.studioName, "B");
    expect(await getTenantSetting(e, T2, SETTINGS_KEYS.studioName)).toBe("B");
    expect(await getTenantSetting(e, T1, SETTINGS_KEYS.studioName)).toBe("A");
  });

  it.skip("Enable in T7.2z: B can dismiss the wizard after A did", async () => {
    await dismissWizard(e, T1, "/admin").catch(() => {});
    const r = await dismissWizard(e, T2, "/admin").catch((x) => x as Response);
    expect((r as Response).status).toBe(303);
  });

  it.skip("Enable in T7.2z: a photo write of B (warm_stamp trigger) works while A has a stamp", async () => {
    await env.DB.prepare(
      "INSERT INTO settings (tenant_id,key,value) VALUES (?1,'warm_stamp','x')",
    )
      .bind(T1)
      .run();
    await env.DB.prepare(
      "INSERT INTO galleries (id, tenant_id, slug, title, drive_folder_id, published) VALUES ('gb', ?1, 'b', 'B', 'fb', 1)",
    )
      .bind(T2)
      .run();
    await env.DB.prepare(
      "INSERT INTO photos (id, tenant_id, gallery_id, drive_file_id, name, sort_order) VALUES ('pb', ?1, 'gb', 'db', 'n.jpg', 0)",
    )
      .bind(T2)
      .run();
    expect(await getTenantSetting(e, T2, "warm_stamp")).toBeTruthy();
  });

  it.skip("Enable in T7.2z: disconnect of B never touches A's rows", async () => {
    await putTenantSetting(e, T1, SETTINGS_KEYS.googleRefreshToken, "r1");
    await putTenantSetting(e, T2, SETTINGS_KEYS.googleRefreshToken, "r2");
    await disconnectGoogleFor(e, T2);
    expect(
      await getTenantSetting(e, T1, SETTINGS_KEYS.googleRefreshToken),
    ).toBe("r1");
  });
});
