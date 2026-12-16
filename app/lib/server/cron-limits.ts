/**
 * Limits of the every-minute cron tick (T7.6, cron-tick.ts). One definition:
 * the tick, its tests and DEPLOY.md all read these.
 *
 * The tick runs inside ONE Workers Free invocation: 50 D1 queries and 50
 * subrequests (d1-limits.ts). The checks get a fixed slice of both, the sync
 * gets what the checks left, the warm gets what the sync left.
 */

/** Tenants looked at per tick (their state is ONE query, `IN (...)` stays far under 100 bound parameters). */
export const CRON_WINDOW = 10;
/** Connected tenants listed per tick (one D1 query, bounded). More are not looked at (the list is ordered by id). */
export const CRON_TENANTS_MAX = 200;
/** D1 queries the Drive change checks may spend (the list and the state read are not part of it). */
export const CRON_CHECK_D1_BUDGET = 15;
/** Drive + OAuth subrequests the change checks may spend. */
export const CRON_CHECK_SUBREQUESTS_BUDGET = 16;
/** Worst case of ONE check: an OAuth refresh (read refresh token, read cache, write cache, guard) plus the changes call. */
export const CRON_CHECK_D1_PER_CHECK = 6;
/** Worst case of ONE check: OAuth refresh + changes.list. */
export const CRON_CHECK_SUBREQUESTS_PER_CHECK = 2;
/**
 * Safety net: a tenant whose last sync attempt is older than this is fully
 * synced even when Drive reports no change (grace periods of missing files
 * mature, a conflict note clears). Just under the old 15-minute cron.
 */
export const CRON_SAFETY_SYNC_MS = 14 * 60_000;
/** After a failed check or sync a tenant is left alone this long (one error write per window, not per minute). */
export const CRON_ERROR_BACKOFF_MS = 5 * 60_000;
/** Syncs attempted per tick when the first ones fail or find the tenant locked (a success ends the loop). */
export const CRON_SYNC_ATTEMPTS = 2;
/** Warm candidates tried per tick when the first ones turn out locked / sync running. */
export const CRON_WARM_ATTEMPTS = 3;

/** Every Drive and OAuth fetch of the tick is aborted after this long (a hung call cannot hold the invocation). */
export const CRON_FETCH_TIMEOUT_MS = 5_000;
/**
 * One tenant's change check (token refresh + one changes call) gets this long;
 * past it the check counts as failed (normal back-off, recorded under that
 * tenant only) and the tick goes on. Not longer than CRON_FETCH_TIMEOUT_MS (the
 * per-call abort) and long enough for a healthy refresh + call, so a slow but
 * working tenant is not reported as broken.
 */
export const CRON_CHECK_TIMEOUT_MS = 4_000;
/**
 * The whole check phase stops starting checks after this long (each check's
 * race is also cut to what is left), so hung tenants cannot stretch a tick:
 * the checks never take more than this, whatever the number of hung tenants.
 * The tenants not reached are NOT recorded as failed; the clock rotation puts
 * them first on a later tick. Wall time of a tick = at most this + one sync.
 */
export const CRON_CHECK_PHASE_MS = 8_000;
/** A check is not started with less than this left of the phase (it could not finish). */
export const CRON_CHECK_MIN_START_MS = 500;
/**
 * Minimum time between two CHANGE-triggered syncs of one tenant. The changes
 * feed covers the WHOLE Drive (every file the account can see, not only the
 * studio folder), so a busy Drive reports changes all day; this caps its syncs
 * at 30 per hour. The 14-minute safety sync is separate.
 */
export const CRON_MIN_CHANGE_SYNC_MS = 2 * 60_000;
/** D1 queries kept for what follows a sync's last batch: lock release, `sync_last_ok`, and one of slack (an error record). */
export const CRON_SYNC_D1_TAIL = 3;
/** A sync that starts with at least this many D1 queries of allowance and still runs out is simply too big for one Free invocation. */
export const CRON_FRESH_SYNC_D1_MIN = 40;
