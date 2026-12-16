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
  lastError?: { at: string; message: string; kind?: "check" };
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
 * The connected tenants this minute may serve: those with a Google connection
 * (a primary-key probe per tenant, no scan of `settings`), or every tenant in
 * mock mode (dev/tests), ordered by id. Up to CRON_TENANTS_MAX come back from
 * ONE query; with more, the list is read in pages of CRON_TENANTS_MAX and the
 * clock picks the page (`minute % pages`), so no tenant is left out for good.
 * That case makes 1 extra query for the count (and 1 for a page after the
 * first) and is logged once per tick (counts only).
 */
export async function listCronTenants(
  env: Env,
  minute: number,
): Promise<{ ids: string[]; pages: number }> {
  const db = platform(env);
  const connectedOnly = env.DRIVE_MODE !== "mock";
  const FROM = connectedOnly
    ? "FROM tenants t WHERE EXISTS (SELECT 1 FROM settings s WHERE s.tenant_id = t.id AND s.key = ?1)"
    : "FROM tenants t WHERE ?1 IS NOT NULL";
  const page = async (offset: number, limit: number) =>
    (
      await db
        .prepare(`SELECT t.id AS id ${FROM} ORDER BY t.id LIMIT ?2 OFFSET ?3`)
        .bind(SETTINGS_KEYS.googleRefreshToken, limit, offset)
        .all<{ id: string }>()
    ).results.map((r) => r.id);
  const first = await page(0, CRON_TENANTS_MAX + 1);
  if (first.length <= CRON_TENANTS_MAX) return { ids: first, pages: 1 };
  const counted = await db
    .prepare(`SELECT COUNT(*) AS n ${FROM}`)
    .bind(SETTINGS_KEYS.googleRefreshToken)
    .first<{ n: number }>();
  const total = counted?.n ?? first.length;
  const pages = Math.max(1, Math.ceil(total / CRON_TENANTS_MAX));
  const index = ((minute % pages) + pages) % pages;
  console.error(
    `cron: ${total} connected tenants exceed the list bound of ${CRON_TENANTS_MAX}; serving page ${index + 1} of ${pages}`,
  );
  return {
    ids:
      index === 0
        ? first.slice(0, CRON_TENANTS_MAX)
        : await page(index * CRON_TENANTS_MAX, CRON_TENANTS_MAX),
    pages,
  };
}

function parseError(raw: string | undefined): CronTenant["lastError"] {
  if (!raw) return undefined;
  try {
    const v = JSON.parse(raw) as {
      at?: unknown;
      message?: unknown;
      kind?: unknown;
    };
    return typeof v.at === "string" && typeof v.message === "string"
      ? {
          at: v.at,
          message: v.message,
          ...(v.kind === "check" ? { kind: "check" as const } : {}),
        }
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

/** Epoch ms of the tenant's last SYNC attempt (success stamp or recorded sync error; a failed check is not an attempt), 0 when it never ran. */
export function lastAttemptMs(st: CronTenant): number {
  const t = (iso: string | undefined) => {
    const n = iso ? Date.parse(iso) : NaN;
    return Number.isNaN(n) ? 0 : n;
  };
  return Math.max(
    t(st.lastOk),
    st.lastError?.kind === "check" ? 0 : t(st.lastError?.at),
  );
}
