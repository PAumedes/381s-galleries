import { getTenantDrive } from "./drive-factory";
import type { DriveClient } from "./drive-types";
import { runScheduledSync } from "./sync";
import type { SyncOptions } from "./sync";
import type { SyncResult } from "./sync-types";

/**
 * The scheduled sync of ONE tenant (T7.2d): its Google connection, root
 * folder, lock, changes token and rows. Records `sync_last_error` under the
 * tenant and rethrows (see `runScheduledSync`). `drive` is for callers that
 * share one client with other work of the invocation.
 */
export function syncTenant(
  env: Env,
  tenantId: string,
  drive: DriveClient = getTenantDrive(env, tenantId),
  run?: Pick<SyncOptions, "budget" | "d1" | "skipClear">,
): Promise<SyncResult> {
  return runScheduledSync(env, tenantId, drive, run);
}
