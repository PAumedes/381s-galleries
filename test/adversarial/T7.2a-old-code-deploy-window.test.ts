import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, it } from "vitest";
import { testMigrations } from "../support/d1";

// DEPLOY WINDOW: Deploy runs `wrangler d1 migrations apply` BEFORE `wrangler deploy`,
// so the OLD worker (main d1e636b) runs on the NEW schema. These are the literal
// OLD statements (git show d1e636b:<file>). Each must keep working on the migrated DB.
const OLD: Record<string, [string, unknown[]]> = {
  "rate-limit.ts:42 (every PIN / visitor / download rate limit)": [
    `INSERT INTO rate_limits (key, count, window_start) VALUES (?1, 1, ?2)
     ON CONFLICT (key) DO UPDATE SET
       count = CASE WHEN window_start <= ?3 THEN 1 ELSE count + 1 END,
       window_start = CASE WHEN window_start <= ?3 THEN ?2 ELSE window_start END
     RETURNING count`,
    ["pin:x", "2026-01-01T00:00:00Z", "2025-01-01T00:00:00Z"],
  ],
  "sync-state.ts:106 acquireLock (sync lock)": [
    "INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value WHERE settings.value < ?3",
    ["sync_lock", "2026|x", "2027"],
  ],
  "warm.ts:231 runScheduledWarm lock (warm cron)": [
    "INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value WHERE settings.value < ?3",
    ["warm_lock", "2026|x", "2027"],
  ],
  "gallery-delete.ts:99 takeSyncLock": [
    "INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value WHERE settings.value < ?3",
    ["sync_lock", "2026|y", "2027"],
  ],
  "google-oauth-flow.ts:177 consumeState (OAuth callback replay guard)": [
    "INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO NOTHING",
    ["oauth_state_used:n", "1"],
  ],
  "google-token.ts:63 cacheAccessToken": [
    "INSERT INTO settings (key, value) SELECT ?1, ?2 WHERE EXISTS (SELECT 1 FROM settings WHERE key = ?3 AND value = ?4) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    ["google_access", "tok", "google_refresh", "r"],
  ],
  "gallery-warm-cursor.ts:62 saveCursor": [
    `INSERT INTO settings (key, value) SELECT ?1, ?2 WHERE EXISTS (SELECT 1 FROM galleries WHERE id = ?3)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    ["warm_cursor:g1", "done", "g1"],
  ],
  "settings.ts:63 putSetting / sync-album.ts warm marker + pending deletes (drizzle onConflictDoUpdate target key)":
    [
      `insert into "settings" ("key", "value") values (?, ?) on conflict ("key") do update set "value" = ?`,
      ["studio_name", "x", "x"],
    ],
};

beforeAll(async () => {
  await applyD1Migrations(env.DB, testMigrations());
  await env.DB.prepare(
    "INSERT INTO settings (key, value) VALUES ('google_refresh','r')",
  ).run();
  await env.DB.prepare(
    "INSERT INTO galleries (id, drive_folder_id, slug, title) VALUES ('g1','f1','s','T')",
  ).run();
});

describe("T7.2a deploy window: OLD worker statements on the NEW schema", () => {
  for (const [name, [sql, binds]] of Object.entries(OLD)) {
    it(`${name} still executes`, async () => {
      await env.DB.prepare(sql)
        .bind(...binds)
        .run();
    });
  }
});
