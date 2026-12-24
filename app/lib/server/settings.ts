import { and, eq, inArray } from "drizzle-orm";
import { schema } from "../../db";
import { forTenant } from "./tenant-db";

/** Every `settings` key the app uses (PLAN section 4). */
export const SETTINGS_KEYS = {
  driveRootId: "drive_root_id",
  googleRefreshToken: "google_refresh_token",
  googleAccessToken: "google_access_token",
  /** Prefix: one row per consumed OAuth state nonce. */
  oauthStateUsedPrefix: "oauth_state_used:",
  driveChangesToken: "drive_changes_token",
  /** Random value written whenever the changes token is forgotten on purpose: a sync that was already running then does not store its token (sync-state.ts). */
  syncReset: "sync_reset",
  syncLock: "sync_lock",
  r2PendingDeletes: "r2_pending_deletes",
  syncLastError: "sync_last_error",
  /** ISO time of the last successful sync (cron or admin button). */
  syncLastOk: "sync_last_ok",
  /** Display name of the saved root folder (never the id). */
  driveRootName: "drive_root_name",
  /** Studio name override (admin setup); env STUDIO_NAME is the fallback. */
  studioName: "studio_name",
  studioTimezone: "studio_timezone",
  /** "1" = the studio appears on the platform apex homepage (T7.12); absent = it does not. */
  homeListed: "home_listed",
  /** Uploaded logo metadata `{t: type, v: version}` per variant (file in R2 under brand/). */
  logoOnLight: "logo_on_light",
  logoOnDark: "logo_on_dark",
  /** Albums a sync could not add because their Drive folder is bound to another account (count only; T7.2d). Kept until a run ends with none, so quiet "unchanged" runs never hide it. */
  syncConflicts: "sync_conflicts",
  /** Folders a sync could not turn into galleries because the tenant reached its gallery cap (count only; T7.7). Kept until a run ends with none. */
  syncCapped: "sync_capped",
  /** Cache-warm lock `<iso>|<uuid>` (expiry + owner), like sync_lock. */
  warmLock: "warm_lock",
  /** ISO time until which the warm cron skips its scan (nothing was stale). */
  warmIdle: "warm_idle",
  /** Random value bumped by DB triggers whenever photos/watermark change (see migration 0012). */
  warmStamp: "warm_stamp",
  /** Prefix: one row per gallery, `<phase>:<offset>:<warm_stamp>` or `done:<warm_stamp>` (gallery-warm.ts). */
  warmCursorPrefix: "warm_cursor:",
  /** Prefix: one row per gallery a sync added/changed photos in; value = ISO time. Cleared when its warm walk finishes (warm-after-sync.ts). */
  warmPendingPrefix: "warm_pending:",
  /** "1" once the owner dismissed the first-steps banner on the admin home (T6.58). */
  wizardDismissed: "wizard_dismissed",
  /** ISO time the last orphan-cache scan finished; the delete pass needs a recent one (T6.59). */
  orphanSweepScanned: "orphan_sweep_scanned",
  /** The cursor the running dry run expects next (`""` = it expects none); a scan that does not follow it never unlocks the delete (T6.59). */
  orphanSweepNext: "orphan_sweep_next",
} as const;

type SettingsEnv = Pick<Env, "DB">;

/**
 * Every accessor names its tenant (T7.2h): the key is unique per tenant only,
 * so a read or write without one would hit whichever tenant owns the row.
 */
export async function getTenantSetting(
  env: SettingsEnv,
  tenantId: string,
  key: string,
): Promise<string | undefined> {
  const [r] = await forTenant(env, tenantId)
    .db.select()
    .from(schema.settings)
    .where(
      and(eq(schema.settings.tenantId, tenantId), eq(schema.settings.key, key)),
    );
  return r?.value;
}

/** Several settings of one tenant in ONE query (a missing key is simply absent). */
export async function getTenantSettings(
  env: SettingsEnv,
  tenantId: string,
  keys: string[],
): Promise<Map<string, string>> {
  const rows = await forTenant(env, tenantId)
    .db.select()
    .from(schema.settings)
    .where(
      and(
        eq(schema.settings.tenantId, tenantId),
        inArray(schema.settings.key, keys),
      ),
    );
  return new Map(rows.map((r) => [r.key, r.value]));
}

export async function putTenantSetting(
  env: SettingsEnv,
  tenantId: string,
  key: string,
  value: string,
): Promise<void> {
  await forTenant(env, tenantId)
    .db.insert(schema.settings)
    .values({ tenantId, key, value })
    .onConflictDoUpdate({
      target: [schema.settings.tenantId, schema.settings.key],
      set: { value },
    });
}

export async function deleteTenantSetting(
  env: SettingsEnv,
  tenantId: string,
  key: string,
): Promise<void> {
  await forTenant(env, tenantId)
    .db.delete(schema.settings)
    .where(
      and(eq(schema.settings.tenantId, tenantId), eq(schema.settings.key, key)),
    );
}

/** A positive-integer counter kept as a setting (a note's count); 0 when absent or not a positive number. */
export function parseCount(raw: string | undefined): number {
  const n = Number.parseInt(raw ?? "", 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export async function getTenantCount(
  env: SettingsEnv,
  tenantId: string,
  key: string,
): Promise<number> {
  return parseCount(await getTenantSetting(env, tenantId, key));
}
