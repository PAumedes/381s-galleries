import { TENANT_1_ID } from "../app/lib/constants";
import { migrateDb } from "./support/d1";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import {
  SETTINGS_KEYS,
  deleteTenantSetting,
  getTenantSetting,
  putTenantSetting,
} from "../app/lib/server/settings";

beforeAll(async () => {
  await migrateDb();
});

describe("settings helpers", () => {
  it("get/put/delete roundtrip with upsert", async () => {
    expect(await getTenantSetting(env, TENANT_1_ID, "t_key")).toBeUndefined();
    await putTenantSetting(env, TENANT_1_ID, "t_key", "a");
    await putTenantSetting(env, TENANT_1_ID, "t_key", "b");
    expect(await getTenantSetting(env, TENANT_1_ID, "t_key")).toBe("b");
    await deleteTenantSetting(env, TENANT_1_ID, "t_key");
    expect(await getTenantSetting(env, TENANT_1_ID, "t_key")).toBeUndefined();
  });
  it("exposes the documented keys", () => {
    expect(SETTINGS_KEYS).toMatchObject({
      driveRootId: "drive_root_id",
      googleRefreshToken: "google_refresh_token",
      googleAccessToken: "google_access_token",
      driveChangesToken: "drive_changes_token",
      syncLock: "sync_lock",
      r2PendingDeletes: "r2_pending_deletes",
      syncLastError: "sync_last_error",
    });
    expect(SETTINGS_KEYS.oauthStateUsedPrefix).toBe("oauth_state_used:");
  });
});
