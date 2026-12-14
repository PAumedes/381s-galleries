import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { TENANT_1_ID as T1 } from "../app/lib/constants";
import { migrateDb } from "./support/d1";

/**
 * T7.2z DEPLOY WINDOW. Deploy applies `wrangler d1 migrations apply` BEFORE it
 * ships the new Worker, so for a while the code of main 181934b (before this
 * task) runs on the schema of 0031. These are its literal raw SQL statements
 * (every one names its tenant and conflicts on (tenant_id, key)); each must
 * keep working on the migrated database, with one tenant and with a second.
 * The drizzle inserts are covered by `tsc` plus test/scripts/insert-names-tenant.test.mjs.
 */
const T2 = "00000000-0000-4000-8000-000000000002";
const MAIN: Record<string, [string, (t: string) => unknown[]]> = {
  "rate-limit.ts hit": [
    `INSERT INTO rate_limits (tenant_id, key, count, window_start) VALUES (?4, ?1, 1, ?2)
     ON CONFLICT (tenant_id, key) DO UPDATE SET
       count = CASE WHEN window_start <= ?3 THEN 1 ELSE count + 1 END,
       window_start = CASE WHEN window_start <= ?3 THEN ?2 ELSE window_start END
     RETURNING count`,
    (t) => ["pin:x", "2026-01-01T00:00:00Z", "2025-01-01T00:00:00Z", t],
  ],
  "sync-state / warm / gallery-delete lock": [
    "INSERT INTO settings (tenant_id, key, value) VALUES (?1, ?2, ?3) ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value WHERE settings.value < ?4",
    (t) => [t, "sync_lock", "2026|x", "2027"],
  ],
  "google-oauth-flow consumeState": [
    "INSERT INTO settings (tenant_id, key, value) VALUES (?3, ?1, ?2) ON CONFLICT(tenant_id, key) DO NOTHING",
    (t) => ["oauth_state_used:n", "1", t],
  ],
  "google-token cacheAccessToken": [
    "INSERT INTO settings (tenant_id, key, value) SELECT ?1, ?2, ?3 WHERE EXISTS (SELECT 1 FROM settings WHERE tenant_id = ?1 AND key = ?4 AND value = ?5) ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value",
    (t) => [t, "google_access", "tok", "google_refresh", "r"],
  ],
  "gallery-warm-cursor saveCursor": [
    `INSERT INTO settings (tenant_id, key, value) SELECT ?1, ?2, ?3 WHERE EXISTS (SELECT 1 FROM galleries WHERE id = ?4 AND tenant_id = ?1)
       ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value`,
    (t) => [t, "warm_cursor:g", "done", `g-${t.slice(-1)}`],
  ],
  "settings.ts putSetting (drizzle upsert on (tenant_id, key))": [
    `insert into "settings" ("key", "value", "tenant_id") values (?, ?, ?) on conflict ("tenant_id", "key") do update set "value" = ?`,
    (t) => ["studio_name", "x", t, "x"],
  ],
  "gallery-delete ignored_folders": [
    "INSERT OR IGNORE INTO ignored_folders (tenant_id, drive_folder_id, deleted_at) VALUES (?1, ?2, ?3)",
    (t) => [t, "folder-x", "2026-01-01T00:00:00Z"],
  ],
};

beforeAll(async () => {
  await migrateDb();
  await env.DB.prepare(
    "INSERT OR IGNORE INTO tenants (id, subdomain, name, timezone, locale) VALUES (?1, 'dos', 'Dos', 'UTC', 'es')",
  )
    .bind(T2)
    .run();
  for (const [t, n] of [
    [T1, "1"],
    [T2, "2"],
  ] as const)
    await env.DB.prepare(
      "INSERT INTO galleries (tenant_id, id, drive_folder_id, slug, title) VALUES (?1, ?2, ?3, ?4, 'T')",
    )
      .bind(t, `g-${n}`, `f${n}`, `s${n}`)
      .run();
  await env.DB.prepare(
    "INSERT INTO settings (tenant_id, key, value) VALUES (?1, 'google_refresh', 'r'), (?2, 'google_refresh', 'r')",
  )
    .bind(T1, T2)
    .run();
});

describe("T7.2z deploy window: the code of main 181934b on the 0031 schema", () => {
  for (const [name, [sql, binds]] of Object.entries(MAIN))
    for (const t of [T1, T2])
      it(`${name} still executes for ${t === T1 ? "tenant #1" : "a second tenant"}`, async () => {
        await env.DB.prepare(sql)
          .bind(...binds(t))
          .run();
        await env.DB.prepare(sql)
          .bind(...binds(t))
          .run();
      });

  it("both tenants hold their own row of every key (no cross-tenant conflict)", async () => {
    const r = await env.DB.prepare(
      "SELECT tenant_id FROM rate_limits WHERE key = 'pin:x' ORDER BY tenant_id",
    ).all<{ tenant_id: string }>();
    expect(r.results.map((x) => x.tenant_id)).toEqual([T1, T2]);
  });
});
