import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runCronTick } from "../../app/lib/server/cron-tick";
import { SETTINGS_KEYS } from "../../app/lib/server/settings";
import type { DriveClient } from "../../app/lib/server/drive-types";
import { migrateDb, resetTables } from "../support/d1";

const MULTI = {
  ...env,
  DRIVE_MODE: "google",
  TENANT_BASE_DOMAIN: "shots.test",
} as Env;
const A = "00000000-0000-4000-8000-000000000002";
const B = "00000000-0000-4000-8000-000000000003";

beforeAll(async () => {
  await migrateDb();
  for (const [t, s] of [
    [A, "dos"],
    [B, "tres"],
  ])
    await env.DB.prepare(
      "INSERT OR IGNORE INTO tenants (id, subdomain, name, timezone, locale) VALUES (?1, ?2, ?2, 'UTC', 'es')",
    )
      .bind(t, s)
      .run();
});
beforeEach(async () => {
  await resetTables(
    "photo_approvals",
    "visitors",
    "photo_versions",
    "delivery_rounds",
    "downloads",
    "gallery_views",
    "photos",
    "galleries",
    "clients",
    "ignored_folders",
    "settings",
    "rate_limits",
  );
  for (const t of [A, B])
    for (const [k, v] of [
      [SETTINGS_KEYS.googleRefreshToken, "enc"],
      [SETTINGS_KEYS.driveRootId, "r"],
      [SETTINGS_KEYS.driveChangesToken, "0"],
      [SETTINGS_KEYS.syncLastOk, new Date().toISOString()],
    ])
      await env.DB.prepare(
        "INSERT INTO settings (tenant_id,key,value) VALUES (?1,?2,?3)",
      )
        .bind(t, k, v)
        .run();
});

describe("T7.6 a hung Drive call of one tenant", () => {
  it("does not stop the tick from checking and syncing the other tenant (no per-call timeout today)", async () => {
    const hung = {
      listChanges: () => new Promise(() => {}),
      subrequests: () => 0,
    } as unknown as DriveClient;
    const ok = {
      listChanges: async () => ({ changed: true, newStartPageToken: "1" }),
      subrequests: () => 0,
    } as unknown as DriveClient;
    const synced: string[] = [];
    const tick = runCronTick(MULTI, {
      now: new Date(),
      driveFor: (_e, id) => (id === A ? hung : ok),
      sync: async (_e, t) => {
        synced.push(t);
        return {
          galleries: { created: 0, updated: 0, archived: 0 },
          photos: { added: 0, updated: 0, removed: 0 },
          issues: 0,
          subrequests: 0,
        };
      },
      warm: async () => ({ skipped: "idle" }),
    }).catch(() => {});
    // Realistic budget: a real check (OAuth refresh + changes) may take a few
    // seconds, so the hung tenant gets up to ~6 s before B must have been synced.
    const deadline = Date.now() + 6000;
    while (!synced.includes(B) && Date.now() < deadline)
      await new Promise((r) => setTimeout(r, 50));
    expect(synced).toContain(B);
    await tick;
  }, 15_000);
});
