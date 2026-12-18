/**
 * The every-minute cron tick (T7.6): ONE Workers Free invocation serves all
 * tenants, within 50 D1 queries and 50 subrequests.
 *
 *  1. list the connected tenants (1 query; legacy single-tenant mode, i.e.
 *     TENANT_BASE_DOMAIN unset, serves tenant #1 only and skips the list; more
 *     than CRON_TENANTS_MAX are read in pages chosen by the clock) and take
 *     this turn's window of at most CRON_WINDOW of them (rotation by the
 *     clock, nothing stored), then read their bookkeeping (1 query);
 *  2. tenants already KNOWN to be due (never synced, or last sync attempt
 *     older than CRON_SAFETY_SYNC_MS) are synced first, before any check
 *     spends queries or time; the oldest attempt goes first;
 *  3. otherwise, per tenant of the window, one cheap Drive "changes" call with
 *     the stored token (no D1 query, no write; stops at the first page that
 *     shows a change), within the check budgets and a per-check timeout; a
 *     tenant whose sync lock is held, whose last error is recent, or that was
 *     synced less than CRON_MIN_CHANGE_SYNC_MS ago is not checked; the one with
 *     changes and the oldest last attempt is synced;
 *  4. warm ONE tenant with stale work (idle markers excluded; rotation by the
 *     clock), with what is left of the invocation.
 *
 * One sync per tick, with a D1 allowance of what the tick has not yet spent.
 * An idle tick writes nothing. Failures are recorded under the tenant that
 * failed (generic text, no ids) and never stop the others; in legacy mode a
 * failure still fails the cron run, as before.
 */
import { nowIso } from "../../db";
import { TENANT_1_ID } from "../constants";
import {
  CRON_CHECK_D1_BUDGET,
  CRON_CHECK_D1_PER_CHECK,
  CRON_CHECK_MIN_START_MS,
  CRON_CHECK_PHASE_MS,
  CRON_CHECK_SUBREQUESTS_BUDGET,
  CRON_CHECK_SUBREQUESTS_PER_CHECK,
  CRON_CHECK_TIMEOUT_MS,
  CRON_ERROR_BACKOFF_MS,
  CRON_FETCH_TIMEOUT_MS,
  CRON_FRESH_SYNC_D1_MIN,
  CRON_MIN_CHANGE_SYNC_MS,
  CRON_SAFETY_SYNC_MS,
  CRON_SYNC_ATTEMPTS,
  CRON_SYNC_D1_TAIL,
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
  d1QueriesPerInvocation,
  FREE_SUBREQUESTS_PER_INVOCATION,
  INVOCATION_SAFETY,
  SYNC_SUBREQUEST_BUDGET,
} from "./d1-limits";
import { getTenantDrive } from "./drive-factory";
import { DriveError } from "./drive-types";
import type { DriveClient } from "./drive-types";
import { GoogleAuthError } from "./google-auth";
import {
  deleteTenantSetting,
  putTenantSetting,
  SETTINGS_KEYS,
} from "./settings";
import { SyncD1BudgetError } from "./sync-scan";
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
    run: {
      budget: number;
      d1: { used(): number; budget: number };
      skipClear: { error: boolean; warmIdle: boolean };
    },
  ) => Promise<SyncResult>;
  warm?: (
    env: Env,
    tenantId: string,
    drive: DriveClient,
    spent: { d1Reserved: number; driveBudget: number },
  ) => Promise<WarmOutcome>;
  /** Per-check timeout (tests shorten it). */
  checkTimeoutMs?: number;
  /** Deadline of the whole check phase (tests shorten it). */
  checkPhaseMs?: number;
  /** Milliseconds clock of the check-phase deadline (tests inject one; default `Date.now`). */
  clock?: () => number;
}

/** The text recorded for a tenant whose connection broke (also what the warm skips on). */
export const RECONNECT_MESSAGE = "Google connection needs to be reconnected";
const TIMEOUT_MESSAGE = "Drive check timed out";
const TOO_BIG_MESSAGE =
  "Library too large to sync within the plan's D1 query limit";

class CheckTimeout extends Error {
  constructor() {
    super("check timed out");
    this.name = "CheckTimeout";
  }
}

/** Generic, id-free text of a failed change check. */
function checkFailure(err: unknown): string {
  if (err instanceof CheckTimeout) return TIMEOUT_MESSAGE;
  if (err instanceof GoogleAuthError) return RECONNECT_MESSAGE;
  if (err instanceof DriveError)
    return `Drive check failed (HTTP ${err.status})`;
  return "Drive check failed";
}

const errName = (err: unknown) => (err instanceof Error ? err.name : "error");

function within<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new CheckTimeout()), ms);
    work.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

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

/** A failed check is recorded as `kind: "check"`: it backs the tenant off but is not a sync attempt. */
async function recordError(
  env: Env,
  tenantId: string,
  message: string,
  kind?: "check",
) {
  try {
    await putTenantSetting(
      env,
      tenantId,
      SETTINGS_KEYS.syncLastError,
      JSON.stringify({ at: nowIso(), message, ...(kind ? { kind } : {}) }),
    );
  } catch {
    console.error("cron: could not record last error");
  }
}

/** One Drive call: has anything changed since the stored token? A stale token (400/404) means "rescan". */
async function hasChanges(drive: DriveClient, token: string): Promise<boolean> {
  try {
    return (await drive.listChanges(token, { stopAtFirstChange: true }))
      .changed;
  } catch (err) {
    if (err instanceof DriveError && (err.status === 400 || err.status === 404))
      return true;
    throw err;
  }
}

const inBackoff = (st: CronTenant, now: Date) =>
  !!st.lastError &&
  now.getTime() - Date.parse(st.lastError.at) < CRON_ERROR_BACKOFF_MS;

const runSyncOf: NonNullable<TickDeps["sync"]> = (env, id, drive, run) =>
  syncTenant(env, id, drive, run);

const runWarm: NonNullable<TickDeps["warm"]> = (env, id, drive, spent) =>
  warmCronTenant(env, id, drive, spent);

/**
 * When each tenant last had a CHANGE-triggered sync (this isolate only, no
 * write): the changes feed covers the whole Drive, so a busy Drive would
 * otherwise sync every minute. Best effort by design: a fresh isolate starts
 * empty, which at worst allows one more sync per tick.
 */
const changeSyncedAt = new Map<string, number>();
/** Test hook: forget the in-memory change-sync times. */
export function resetCronMemory(): void {
  changeSyncedAt.clear();
}

export async function runCronTick(
  baseEnv: Env,
  deps: TickDeps = {},
): Promise<void> {
  const now = deps.now ?? new Date();
  const legacy = parseBaseDomains(baseEnv.TENANT_BASE_DOMAIN) === null;
  const meter = meterD1(baseEnv);
  const env = meter.env;
  const drives = new TickDrives(
    env,
    deps.driveFor ??
      ((e, id) =>
        getTenantDrive(e, id, { fetchTimeoutMs: CRON_FETCH_TIMEOUT_MS })),
  );
  const minute = minuteIndex(now);
  const d1Limit = d1QueriesPerInvocation(baseEnv);
  let failures = 0;

  let ids: string[] = [TENANT_1_ID];
  let pages = 1;
  if (!legacy) {
    const listed = await listCronTenants(env, minute);
    ids = listed.ids;
    pages = listed.pages;
  }
  // One step of the rotations per visit of a page (all of them when there is one page).
  const turn = Math.floor(minute / pages);
  const win = windowOf(ids, turn);
  const states = await readCronStates(env, win);
  const d1AtStart = meter.used();
  const ordered = rotateFrom(win, turn % Math.max(win.length, 1)).map((id) =>
    states.get(id)!,
  );
  const eligible = ordered.filter(
    (st) => !lockHeld(st.syncLock, now) && !inBackoff(st, now),
  );
  const byAttempt = (list: CronTenant[]) =>
    // Stable: ties keep the rotated order, so equals take turns.
    [...list].sort((a, b) => lastAttemptMs(a) - lastAttemptMs(b));

  // Subrequests spent, as far as the Drive clients show it; a sync's own report is a floor.
  let reportedFloor = 0;
  let attempts = 0;
  const spent = () => Math.max(drives.used(), reportedFloor);

  /** Syncs the first of `list` that runs; true when one did (one sync per tick). */
  async function syncFirst(
    list: CronTenant[],
    onDone?: (tenantId: string) => void,
  ): Promise<boolean> {
    const sync = deps.sync ?? runSyncOf;
    for (const st of list) {
      if (attempts >= CRON_SYNC_ATTEMPTS) return false;
      const before = drives.used();
      const budget = Math.min(
        SYNC_SUBREQUEST_BUDGET,
        FREE_SUBREQUESTS_PER_INVOCATION - before - 1,
      );
      const d1Cap = d1Limit - CRON_SYNC_D1_TAIL;
      const d1Left = d1Cap - meter.used();
      // Not enough left for a useful run: try again next tick with a fresh budget (nothing recorded).
      if (budget < MIN_USEFUL_BUDGET || d1Left < MIN_USEFUL_D1_BUDGET)
        return false;
      attempts++;
      try {
        const r = await sync(env, st.id, drives.of(st.id), {
          budget,
          d1: { used: meter.used, budget: d1Cap },
          skipClear: {
            error: st.lastError === undefined,
            warmIdle: st.warmIdle === undefined,
          },
        });
        if (r.skipped === "locked") continue;
        st.syncLock = undefined;
        if (r.photos.added + r.photos.updated > 0) st.warmIdle = undefined;
        reportedFloor = before + r.subrequests;
        onDone?.(st.id);
        return true;
      } catch (err) {
        if (err instanceof SyncD1BudgetError) {
          // Only a run that had (nearly) the whole allowance and still ran out is a real problem.
          if (d1Left >= CRON_FRESH_SYNC_D1_MIN) {
            failures++;
            await recordError(env, st.id, TOO_BIG_MESSAGE);
          }
          return false;
        }
        failures++;
        // The sync recorded its own generic error under the tenant (runScheduledSync).
        console.error("cron: sync failed", errName(err));
      }
    }
    return false;
  }

  // 2. Tenants known to be due need no Drive call: sync the one that waited longest first.
  const known = eligible.filter(
    (st) => now.getTime() - lastAttemptMs(st) >= CRON_SAFETY_SYNC_MS,
  );
  const synced = await syncFirst(byAttempt(known));

  // 3. Otherwise ask Drive about the rest (rotated start: a tight budget starves nobody).
  if (!synced) {
    const checkTimeout = deps.checkTimeoutMs ?? CRON_CHECK_TIMEOUT_MS;
    const clock = deps.clock ?? Date.now;
    const phaseEnd = clock() + (deps.checkPhaseMs ?? CRON_CHECK_PHASE_MS);
    const minStart = Math.min(CRON_CHECK_MIN_START_MS, checkTimeout);
    const changed: CronTenant[] = [];
    for (const st of eligible) {
      if (known.includes(st) || !st.connected || !st.root) continue;
      if (st.token === undefined) continue;
      const lastByChange = changeSyncedAt.get(st.id);
      if (
        lastByChange !== undefined &&
        now.getTime() - lastByChange < CRON_MIN_CHANGE_SYNC_MS
      )
        continue;
      if (
        meter.used() - d1AtStart + CRON_CHECK_D1_PER_CHECK >
          CRON_CHECK_D1_BUDGET ||
        drives.used() + CRON_CHECK_SUBREQUESTS_PER_CHECK >
          CRON_CHECK_SUBREQUESTS_BUDGET
      )
        break;
      // Out of phase time: the rest wait for a later tick (not a failure).
      const left = phaseEnd - clock();
      if (left < minStart) break;
      try {
        const token = st.token;
        const drive = drives.of(st.id);
        if (
          await within(hasChanges(drive, token), Math.min(checkTimeout, left))
        )
          changed.push(st);
        // A later good check clears a stale CHECK error (never a sync error).
        if (st.lastError?.kind === "check") {
          st.lastError = undefined;
          await deleteTenantSetting(env, st.id, SETTINGS_KEYS.syncLastError);
        }
      } catch (err) {
        failures++;
        console.error("cron: change check failed", errName(err));
        st.lastError = {
          at: nowIso(),
          message: checkFailure(err),
          kind: "check",
        };
        await recordError(env, st.id, st.lastError.message, "check");
      }
    }
    const byChange = byAttempt(changed);
    await syncFirst(byChange, (id) => changeSyncedAt.set(id, now.getTime()));
  }

  // 4. Warm one tenant with stale work, with what is left of this invocation.
  if (baseEnv.DRIVE_MODE !== "mock") {
    const warm = deps.warm ?? runWarm;
    // Each window comes round every `rounds` turns: advance the priority one step per round.
    const rounds = Math.max(1, Math.ceil(ids.length / Math.max(win.length, 1)));
    const k = Math.floor(turn / rounds);
    const candidates = rotateFrom(
      ordered.filter((st) => warmable(st, now, legacy)),
      k,
    ).slice(0, CRON_WARM_ATTEMPTS);
    for (const st of candidates) {
      const d1Used = meter.used();
      const driveBudget = Math.min(
        FREE_SUBREQUESTS_PER_INVOCATION - INVOCATION_SAFETY - spent(),
        SYNC_SUBREQUEST_BUDGET - 5,
      );
      if (
        d1Limit - INVOCATION_SAFETY - d1Used < MIN_USEFUL_D1_BUDGET ||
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
