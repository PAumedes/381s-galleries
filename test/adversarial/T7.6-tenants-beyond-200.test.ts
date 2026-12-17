import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runCronTick } from "../../app/lib/server/cron-tick";
import { CRON_TENANTS_MAX } from "../../app/lib/server/cron-limits";
import { SETTINGS_KEYS } from "../../app/lib/server/settings";
import type { DriveClient } from "../../app/lib/server/drive-types";
import { migrateDb, resetTables } from "../support/d1";

const MULTI = {
  ...env,
  DRIVE_MODE: "google",
  TENANT_BASE_DOMAIN: "shots.test",
} as Env;
const id = (i: number) =>
  `00000000-0000-4000-8000-${String(5000 + i).padStart(12, "0")}`;

beforeAll(migrateDb);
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
  await env.DB.prepare(
    "DELETE FROM tenants WHERE id LIKE '00000000-0000-4000-8000-0000000050%' OR id LIKE '00000000-0000-4000-8000-00000000%' AND id NOT IN ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000003')",
  ).run();
});

describe("T7.6 tenants past CRON_TENANTS_MAX", () => {
  it("every connected tenant is eventually checked and synced, also when there are more than the list bound", async () => {
    const N = CRON_TENANTS_MAX + 5;
    const stmts = [];
    for (let i = 0; i < N; i++) {
      const t = id(i);
      stmts.push(
        env.DB.prepare(
          "INSERT INTO tenants (id, subdomain, name, timezone, locale) VALUES (?1, ?2, ?2, 'UTC', 'es')",
        ).bind(t, `x${i}`),
      );
      for (const [k, v] of [
        [SETTINGS_KEYS.googleRefreshToken, "enc"],
        [SETTINGS_KEYS.driveRootId, "r"],
        [SETTINGS_KEYS.driveChangesToken, "0"],
        [SETTINGS_KEYS.syncLastOk, new Date().toISOString()],
      ])
        stmts.push(
          env.DB.prepare(
            "INSERT INTO settings (tenant_id,key,value) VALUES (?1,?2,?3)",
          ).bind(t, k, v),
        );
    }
    for (let i = 0; i < stmts.length; i += 50)
      await env.DB.batch(stmts.slice(i, i + 50));
    const synced = new Set<string>();
    const drive = {
      listChanges: async () => ({ changed: true, newStartPageToken: "1" }),
      subrequests: () => 0,
    } as unknown as DriveClient;
    const base = Date.now();
    for (let m = 0; m < 400; m++) {
      await runCronTick(MULTI, {
        now: new Date(base + m * 60_000),
        driveFor: () => drive,
        sync: async (_e, t) => {
          synced.add(t);
          return {
            galleries: { created: 0, updated: 0, archived: 0 },
            photos: { added: 0, updated: 0, removed: 0 },
            issues: 0,
            subrequests: 0,
          };
        },
        warm: async () => ({ skipped: "idle" }),
      });
    }
    const never = Array.from({ length: N }, (_, i) => id(i))
      .filter((_, i) => i >= CRON_TENANTS_MAX)
      .filter((t) => !synced.has(t));
    expect(never).toEqual([]);
  });
});
