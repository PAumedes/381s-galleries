import { nowIso } from "../../db";
import { CRON_TENANTS_MAX, CRON_WINDOW } from "./cron-limits";
import { SETTINGS_KEYS } from "./settings";
import { forPlatform } from "./tenant-db";

/**
 * What the every-minute tick knows about one tenant, read in ONE query for
 * the whole window (T7.6). Only settings keys of sync/warm bookkeeping are
 * read; the refresh token itself is NOT read (only whether the row exists).
 */
export interface CronTenant {
  id: string;
  /** A Google refresh token row exists (in mock mode every tenant counts as connected). */
  connected: boolean;
  root?: string;
  token?: string;
  lastOk?: string;
  lastError?: { at: string; message: string };
  syncLock?: string;
  warmLock?: string;
  warmIdle?: string;
}

const STATE_KEYS = [
  SETTINGS_KEYS.googleRefreshToken,
  SETTINGS_KEYS.driveRootId,
  SETTINGS_KEYS.driveChangesToken,
  SETTINGS_KEYS.syncLastOk,
  SETTINGS_KEYS.syncLastError,
  SETTINGS_KEYS.syncLock,
  SETTINGS_KEYS.warmLock,
  SETTINGS_KEYS.warmIdle,
] as const;

/** Both reads are platform level by nature: the cron looks at every tenant's bookkeeping, never at its data. */
const platform = (env: Env) =>
  forPlatform(env, { crossTenantRead: ["settings"] });

/**
 * Ids (ordered, at most CRON_TENANTS_MAX) of the tenants the tick may serve:
 * those with a Google connection (a primary-key probe per tenant, no scan of
 * `settings`), or every tenant in mock mode (dev/tests, no Google).
 */
export async function listCronTenants(env: Env): Promise<string[]> {
  const db = platform(env);
  const { results } = await (
    env.DRIVE_MODE === "mock"
      ? db
          .prepare("SELECT t.id AS id FROM tenants t ORDER BY t.id LIMIT ?1")
          .bind(CRON_TENANTS_MAX)
      : db
          .prepare(
            "SELECT t.id AS id FROM tenants t WHERE EXISTS (SELECT 1 FROM settings s WHERE s.tenant_id = t.id AND s.key = ?1) ORDER BY t.id LIMIT ?2",
          )
          .bind(SETTINGS_KEYS.googleRefreshToken, CRON_TENANTS_MAX)
  ).all<{ id: string }>();
  return results.map((r) => r.id);
}

function parseError(raw: string | undefined): CronTenant["lastError"] {
  if (!raw) return undefined;
  try {
    const v = JSON.parse(raw) as { at?: unknown; message?: unknown };
    return typeof v.at === "string" && typeof v.message === "string"
      ? { at: v.at, message: v.message }
      : undefined;
  } catch {
    return undefined;
  }
}

/** One query for up to CRON_WINDOW tenants (`ids.length + 8` bound parameters). */
export async function readCronStates(
  env: Env,
  ids: string[],
): Promise<Map<string, CronTenant>> {
  if (ids.length > CRON_WINDOW)
    throw new Error("cron: window larger than CRON_WINDOW");
  const states = new Map<string, CronTenant>(
    ids.map((id) => [id, { id, connected: env.DRIVE_MODE === "mock" }]),
  );
  if (ids.length === 0) return states;
  const marks = ids.map((_, i) => `?${i + 1}`).join(",");
  const keyMarks = STATE_KEYS.map((_, i) => `?${ids.length + i + 1}`).join(",");
  const { results } = await platform(env)
    .prepare(
      `SELECT tenant_id, key, CASE WHEN key = '${SETTINGS_KEYS.googleRefreshToken}' THEN '1' ELSE value END AS value FROM settings WHERE tenant_id IN (${marks}) AND key IN (${keyMarks})`,
    )
    .bind(...ids, ...STATE_KEYS)
    .all<{ tenant_id: string; key: string; value: string }>();
  for (const { tenant_id, key, value } of results) {
    const st = states.get(tenant_id);
    if (!st) continue;
    if (key === SETTINGS_KEYS.googleRefreshToken) st.connected = true;
    else if (key === SETTINGS_KEYS.driveRootId) st.root = value;
    else if (key === SETTINGS_KEYS.driveChangesToken) st.token = value;
    else if (key === SETTINGS_KEYS.syncLastOk) st.lastOk = value;
    else if (key === SETTINGS_KEYS.syncLastError)
      st.lastError = parseError(value);
    else if (key === SETTINGS_KEYS.syncLock) st.syncLock = value;
    else if (key === SETTINGS_KEYS.warmLock) st.warmLock = value;
    else if (key === SETTINGS_KEYS.warmIdle) st.warmIdle = value;
  }
  return states;
}

/** Whole minutes since the epoch: the tick's clock for the (write-free) rotation. */
export const minuteIndex = (now: Date) => Math.floor(now.getTime() / 60_000);

/** `items` read circularly from `offset`. */
export function rotateFrom<T>(items: readonly T[], offset: number): T[] {
  if (items.length === 0) return [];
  const o = ((offset % items.length) + items.length) % items.length;
  return [...items.slice(o), ...items.slice(0, o)];
}

/**
 * This minute's window: CRON_WINDOW consecutive ids (circular) starting where
 * the previous window ended, so every tenant is in a window at least every
 * ceil(N / CRON_WINDOW) minutes. No stored cursor: the clock is the cursor, so
 * a quiet tick writes nothing.
 */
export function windowOf(ids: readonly string[], minute: number): string[] {
  if (ids.length <= CRON_WINDOW) return [...ids];
  return rotateFrom(ids, (minute * CRON_WINDOW) % ids.length).slice(
    0,
    CRON_WINDOW,
  );
}

/** Locks are `<expiry iso>|<owner>`. */
export const lockHeld = (value: string | undefined, now: Date) =>
  !!value && value.split("|")[0] > nowIso(now);

/** Epoch ms of the tenant's last sync attempt (success stamp or recorded error), 0 when it never ran. */
export function lastAttemptMs(st: CronTenant): number {
  const t = (iso: string | undefined) => {
    const n = iso ? Date.parse(iso) : NaN;
    return Number.isNaN(n) ? 0 : n;
  };
  return Math.max(t(st.lastOk), t(st.lastError?.at));
}
