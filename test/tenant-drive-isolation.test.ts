import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { TENANT_1_ID } from "../app/lib/constants";
import type { DriveClient } from "../app/lib/server/drive-types";
import { SETTINGS_KEYS } from "../app/lib/server/settings";
import { runScheduledWarm } from "../app/lib/server/warm";
import { migrateDb } from "./support/d1";

/**
 * T7.5: the locks, the changes token and the notes a Drive run leaves are one
 * tenant's. (Tokens and the Google client are in google-token-tenant.test.ts and
 * tenant-sync.test.ts; the sync lock and changes token in tenant-sync.test.ts.)
 */
const T1 = TENANT_1_ID;
const T2 = "00000000-0000-4000-8000-000000000002";
const e = { ...env, DRIVE_MODE: "google" } as Env;
const noDrive = { subrequests: () => 0 } as unknown as DriveClient;
const future = () => new Date(Date.now() + 300_000).toISOString();

const put = (t: string, key: string, value: string) =>
  env.DB.prepare(
    "INSERT INTO settings (tenant_id, key, value) VALUES (?1, ?2, ?3) ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value",
  )
    .bind(t, key, value)
    .run();
const get = async (t: string, key: string) =>
  (
    await env.DB.prepare(
      "SELECT value FROM settings WHERE tenant_id = ?1 AND key = ?2",
    )
      .bind(t, key)
      .first<{ value: string }>()
  )?.value;

beforeAll(async () => {
  await migrateDb();
  await env.DB.prepare(
    "INSERT OR IGNORE INTO tenants (id, subdomain, name, timezone, locale) VALUES (?1, 'dos', 'Dos', 'UTC', 'es')",
  )
    .bind(T2)
    .run();
});
beforeEach(async () => {
  await env.DB.prepare(
    "DELETE FROM settings WHERE key IN ('warm_lock','warm_idle','sync_lock','warm_stamp')",
  ).run();
});

describe("T7.5 warm_lock is per tenant", () => {
  it("A's held warm lock does not stop B, and B's run touches only B's rows", async () => {
    const held = `${future()}|a`;
    await put(T1, SETTINGS_KEYS.warmLock, held);
    const r = await runScheduledWarm(e, T2, noDrive);
    expect(r.skipped).toBeUndefined();
    expect(await get(T1, SETTINGS_KEYS.warmLock)).toBe(held);
    expect(await get(T2, SETTINGS_KEYS.warmLock)).toBeUndefined();
  });

  it("B's held warm lock stops B only", async () => {
    await put(T2, SETTINGS_KEYS.warmLock, `${future()}|b`);
    expect((await runScheduledWarm(e, T2, noDrive)).skipped).toBe("locked");
    expect((await runScheduledWarm(e, T1, noDrive)).skipped).toBeUndefined();
  });

  it("a sync lock held by B does not pause A's warm", async () => {
    await put(T2, SETTINGS_KEYS.syncLock, `${future()}|b`);
    expect((await runScheduledWarm(e, T1, noDrive)).skipped).toBeUndefined();
    expect((await runScheduledWarm(e, T2, noDrive)).skipped).toBe(
      "sync_running",
    );
  });
});
