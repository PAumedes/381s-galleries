/**
 * The every-minute cron tick (T7.6): ONE Workers Free invocation serves all
 * tenants, within 50 D1 queries and 50 subrequests.
 *
 *  1. list the connected tenants (1 query; legacy single-tenant mode, i.e.
 *     TENANT_BASE_DOMAIN unset, serves tenant #1 only and skips the list) and
 *     take this minute's window of at most CRON_WINDOW of them (rotation by
 *     the clock, nothing stored), then read their bookkeeping (1 query);
 *  2. per tenant of the window, one cheap Drive "changes" call with the stored
 *     token (no D1 query, no write), within the check budgets; a tenant whose
 *     sync lock is held or whose last attempt failed a moment ago is skipped;
 *  3. sync the tenant with the OLDEST last sync attempt among those with
 *     changes (or due for the safety net, CRON_SAFETY_SYNC_MS), one per tick;
 *  4. warm ONE tenant with stale work (idle markers excluded; rotation by the
 *     clock), with what is left of the invocation.
 *
 * An idle tick writes nothing. Failures are recorded under the tenant that
 * failed (generic text, no ids) and never stop the others; in legacy mode a
 * failure still fails the cron run, as before.
 */
import { nowIso } from "../../db";
import { TENANT_1_ID } from "../constants";
import {
  CRON_CHECK_D1_BUDGET,
  CRON_CHECK_D1_PER_CHECK,
  CRON_CHECK_SUBREQUESTS_BUDGET,
  CRON_CHECK_SUBREQUESTS_PER_CHECK,
  CRON_ERROR_BACKOFF_MS,
  CRON_SAFETY_SYNC_MS,
  CRON_SYNC_ATTEMPTS,
  CRON_WARM_ATTEMPTS,
} from "./cron-limits";
import {
  lastAttemptMs,
  listCronTenants,
  lockHeld,
  minuteIndex,
  readCronStates,
  rotateFrom,
  windowOf,
} from "./cron-state";
import type { CronTenant } from "./cron-state";
import { meterD1 } from "./d1-meter";
import {
  D1_FREE_QUERIES_PER_INVOCATION,
  FREE_SUBREQUESTS_PER_INVOCATION,
  INVOCATION_SAFETY,
  SYNC_SUBREQUEST_BUDGET,
} from "./d1-limits";
import { getTenantDrive } from "./drive-factory";
import { DriveError } from "./drive-types";
import type { DriveClient } from "./drive-types";
import { GoogleAuthError } from "./google-auth";
import { putTenantSetting, SETTINGS_KEYS } from "./settings";
import { syncTenant } from "./sync-tenant";
import type { SyncResult } from "./sync-types";
import { parseBaseDomains } from "./tenant-host";
import {
  MIN_USEFUL_BUDGET,
  MIN_USEFUL_D1_BUDGET,
  warmCronTenant,
} from "./warm-after-sync";

/** What a warm attempt reports back: only `skipped` decides whether the next candidate is tried. */
export interface WarmOutcome {
  skipped?: string;
  stale?: number;
}

export interface TickDeps {
  now?: Date;
  driveFor?: (env: Env, tenantId: string) => DriveClient;
  sync?: (
    env: Env,
    tenantId: string,
    drive: DriveClient,
    budget: number,
  ) => Promise<SyncResult>;
  warm?: (
    env: Env,
    tenantId: string,
    drive: DriveClient,
    spent: { d1Reserved: number; driveBudget: number },
  ) => Promise<WarmOutcome>;
}

/** The text recorded for a tenant whose connection broke (also what the warm skips on). */
export const RECONNECT_MESSAGE = "Google connection needs to be reconnected";

/** Generic, id-free text of a failed change check. */
function checkFailure(err: unknown): string {
  if (err instanceof GoogleAuthError) return RECONNECT_MESSAGE;
  if (err instanceof DriveError)
    return `Drive check failed (HTTP ${err.status})`;
  return "Drive check failed";
}

const errName = (err: unknown) => (err instanceof Error ? err.name : "error");

/** Drive clients of the tick and the subrequests they spent since they were created. */
class TickDrives {
  private readonly byTenant = new Map<string, DriveClient>();
  private readonly start = new Map<DriveClient, number>();
  constructor(
    private readonly env: Env,
    private readonly make: (env: Env, id: string) => DriveClient,
  ) {}
  of(id: string): DriveClient {
    let d = this.byTenant.get(id);
    if (!d) {
      d = this.make(this.env, id);
      this.byTenant.set(id, d);
      if (!this.start.has(d)) this.start.set(d, d.subrequests());
    }
    return d;
  }
  /** Subrequests spent so far by every distinct client. */
  used(): number {
    let n = 0;
    for (const [d, s] of this.start) n += d.subrequests() - s;
    return n;
  }
}

async function recordError(env: Env, tenantId: string, message: string) {
  try {
    await putTenantSetting(
      env,
      tenantId,
      SETTINGS_KEYS.syncLastError,
      JSON.stringify({ at: nowIso(), message }),
    );
  } catch {
    console.error("cron: could not record last error");
  }
}

/** One Drive call: has anything changed since the stored token? A stale token (400/404) means "rescan". */
async function hasChanges(drive: DriveClient, token: string): Promise<boolean> {
  try {
    return (await drive.listChanges(token)).changed;
  } catch (err) {
    if (err instanceof DriveError && (err.status === 400 || err.status === 404))
      return true;
    throw err;
  }
}

const inBackoff = (st: CronTenant, now: Date) =>
  !!st.lastError &&
  now.getTime() - Date.parse(st.lastError.at) < CRON_ERROR_BACKOFF_MS;

const runWarm: NonNullable<TickDeps["warm"]> = (env, id, drive, spent) =>
  warmCronTenant(env, id, drive, spent);

const runSyncOf: NonNullable<TickDeps["sync"]> = (env, id, drive, budget) =>
  syncTenant(env, id, drive, budget);

export async function runCronTick(
  baseEnv: Env,
  deps: TickDeps = {},
): Promise<void> {
  const now = deps.now ?? new Date();
  const legacy = parseBaseDomains(baseEnv.TENANT_BASE_DOMAIN) === null;
  const meter = meterD1(baseEnv);
  const env = meter.env;
  const drives = new TickDrives(env, deps.driveFor ?? getTenantDrive);
  const minute = minuteIndex(now);
  let failures = 0;

  const ids = legacy ? [TENANT_1_ID] : await listCronTenants(env);
  const win = windowOf(ids, minute);
  const states = await readCronStates(env, win);
  const d1AtStart = meter.used();

  // 2. Which tenants need a sync? (checks rotate their start so a tight budget starves nobody)
  const due: CronTenant[] = [];
  for (const id of rotateFrom(win, minute % Math.max(win.length, 1))) {
    const st = states.get(id)!;
    if (lockHeld(st.syncLock, now) || inBackoff(st, now)) continue;
    const attempted = lastAttemptMs(st);
    if (now.getTime() - attempted >= CRON_SAFETY_SYNC_MS) {
      due.push(st);
      continue;
    }
    if (!st.connected || !st.root) continue;
    if (st.token === undefined) {
      if (attempted === 0) due.push(st);
      continue;
    }
    if (
      meter.used() - d1AtStart + CRON_CHECK_D1_PER_CHECK >
        CRON_CHECK_D1_BUDGET ||
      drives.used() + CRON_CHECK_SUBREQUESTS_PER_CHECK >
        CRON_CHECK_SUBREQUESTS_BUDGET
    )
      break;
    try {
      if (await hasChanges(drives.of(id), st.token)) due.push(st);
    } catch (err) {
      failures++;
      console.error("cron: change check failed", errName(err));
      st.lastError = { at: nowIso(), message: checkFailure(err) };
      await recordError(env, id, st.lastError.message);
    }
  }

  // 3. Sync the tenant that has waited longest; a failed or locked one does not use up the tick.
  due.sort(
    (a, b) => lastAttemptMs(a) - lastAttemptMs(b) || (a.id < b.id ? -1 : 1),
  );
  const sync = deps.sync ?? runSyncOf;
  // Subrequests spent, as far as the Drive clients show it; a sync's own report is a floor.
  let reportedFloor = 0;
  for (const st of due.slice(0, CRON_SYNC_ATTEMPTS)) {
    const before = drives.used();
    const budget = Math.min(
      SYNC_SUBREQUEST_BUDGET,
      FREE_SUBREQUESTS_PER_INVOCATION - before - 1,
    );
    if (budget < MIN_USEFUL_BUDGET) break;
    try {
      const r = await sync(env, st.id, drives.of(st.id), budget);
      if (r.skipped === "locked") continue;
      st.syncLock = undefined;
      if (r.photos.added + r.photos.updated > 0) st.warmIdle = undefined;
      reportedFloor = before + r.subrequests;
      break;
    } catch (err) {
      failures++;
      // The sync recorded its own generic error under the tenant (runScheduledSync).
      console.error("cron: sync failed", errName(err));
    }
  }
  const spent = () => Math.max(drives.used(), reportedFloor);

  // 4. Warm one tenant with stale work, with what is left of this invocation.
  if (baseEnv.DRIVE_MODE !== "mock") {
    const warm = deps.warm ?? runWarm;
    // Each window comes round every `rounds` minutes: advance the priority one step per round.
    const rounds = Math.max(1, Math.ceil(ids.length / Math.max(win.length, 1)));
    const k = Math.floor(minute / rounds);
    const candidates = rotateFrom(
      win
        .map((id) => states.get(id)!)
        .filter((st) => warmable(st, now, legacy)),
      k,
    ).slice(0, CRON_WARM_ATTEMPTS);
    for (const st of candidates) {
      const d1Used = meter.used();
      const driveBudget = Math.min(
        FREE_SUBREQUESTS_PER_INVOCATION - INVOCATION_SAFETY - spent(),
        SYNC_SUBREQUEST_BUDGET - 5,
      );
      if (
        D1_FREE_QUERIES_PER_INVOCATION - INVOCATION_SAFETY - d1Used <
          MIN_USEFUL_D1_BUDGET ||
        driveBudget < MIN_USEFUL_BUDGET
      )
        break;
      try {
        const r = await warm(env, st.id, drives.of(st.id), {
          d1Reserved: d1Used,
          driveBudget,
        });
        if (!r.skipped) break;
      } catch (err) {
        failures++;
        console.error("cron: warm failed", errName(err));
      }
    }
  }

  if (legacy && failures > 0) throw new Error("scheduled run failed");
}

/** Worth a warm attempt: connected, not idle, no warm or sync running, connection not known to be broken. */
function warmable(st: CronTenant, now: Date, legacy: boolean): boolean {
  if (!legacy && !st.connected) return false;
  if (st.warmIdle && st.warmIdle > nowIso(now)) return false;
  if (lockHeld(st.warmLock, now) || lockHeld(st.syncLock, now)) return false;
  return !(st.lastError?.message === RECONNECT_MESSAGE && inBackoff(st, now));
}
