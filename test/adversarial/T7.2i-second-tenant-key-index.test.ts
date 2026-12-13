import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { TENANT_1_ID as T1 } from "../../app/lib/constants";
import { sweepIntent } from "../../app/lib/server/orphan-sweep-action";
import {
  getTenantSetting,
  putTenantSetting,
  SETTINGS_KEYS,
} from "../../app/lib/server/settings";
import { runScheduledWarm } from "../../app/lib/server/warm";
import { migrateDb, resetTables } from "../support/d1";
import { fakeWarmDrive } from "../support/warm";

const T2 = "00000000-0000-4000-8000-000000000002";
const e = { ...env, DRIVE_MODE: "google" } as Env;
const t = ((k: string) => k) as never;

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

describe("T7.2i adversary: warm cron / sweep state of tenant B while A holds the same settings keys", () => {
  it.skip("Enable in T7.2z: runScheduledWarm(B) takes its own warm_lock while A's cron holds one", async () => {
    await putTenantSetting(
      e,
      T1,
      SETTINGS_KEYS.warmLock,
      "9999-01-01T00:00:00.000Z|a",
    );
    const { drive } = fakeWarmDrive();
    const r = await runScheduledWarm(e, T2, drive);
    expect(r.skipped).not.toBe("locked");
  });

  it.skip("Enable in T7.2z: B's finished scan records its own scanned stamp while A has one", async () => {
    await putTenantSetting(
      e,
      T1,
      SETTINGS_KEYS.orphanSweepScanned,
      "2026-01-01T00:00:00.000Z",
    );
    const r = await sweepIntent(e, T2, "sweepScan", new FormData(), t);
    expect(r.ok).toBe(true);
    expect(
      await getTenantSetting(e, T1, SETTINGS_KEYS.orphanSweepScanned),
    ).toBe("2026-01-01T00:00:00.000Z");
    expect(
      await getTenantSetting(e, T2, SETTINGS_KEYS.orphanSweepScanned),
    ).toBeTruthy();
  });
});
