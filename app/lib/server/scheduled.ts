import type { DriveClient } from "./drive-types";
import { TENANT_1_ID } from "../constants";
import { getTenantDrive } from "./drive-factory";
import { syncTenant } from "./sync-tenant";
import { runWarmCron } from "./warm-after-sync";

/** Cron expression of the cache-warming trigger (wrangler.jsonc `triggers.crons`). */
export const WARM_CRON = "* * * * *";

export interface ScheduledHandlers {
  sync: () => Promise<unknown>;
  warm: () => Promise<unknown>;
}

/**
 * Scheduled handler body: `* * * * *` warms the R2 cache, anything else
 * (the 15-minute trigger) runs the Drive sync.
 */
export async function dispatchScheduled(
  cron: string,
  env: Env,
  handlers?: ScheduledHandlers,
): Promise<void> {
  let drive: DriveClient | undefined;
  const d = () => (drive ??= getTenantDrive(env, TENANT_1_ID));
  const h: ScheduledHandlers = handlers ?? {
    // T7.6 (cron fan-out) replaces this single call by one `syncTenant` per
    // tenant with changes; until then the cron syncs tenant #1, as before.
    sync: () => syncTenant(env, TENANT_1_ID, d()),
    // T7.6 fans the minute cron out over the tenants (each with its own Drive).
    warm: () => runWarmCron(env, TENANT_1_ID, d()),
  };
  if (cron.trim() === WARM_CRON) await h.warm();
  else await h.sync();
}
