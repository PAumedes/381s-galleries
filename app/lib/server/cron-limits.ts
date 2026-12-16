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
