import {
  capsApply,
  galleryCap,
  galleryRoom,
  galleryUsage,
} from "./gallery-cap";
import { dropSetting, putSetting } from "./sync-state";
import { SETTINGS_KEYS } from "./settings";
import type { SyncRun } from "./sync-types";

/**
 * The gallery cap inside a sync run (T7.7). A tenant at its cap keeps every
 * gallery it has (and keeps updating them); only NEW albums are left out and
 * counted in a note (`sync_capped`), never a failure.
 */

/** How many galleries this run may still create: `undefined` = no cap (nothing to read when no album is new). */
export async function creatableGalleries(
  { env, tenantId, op }: SyncRun,
  existing: number,
  hasNewAlbums: boolean,
): Promise<number | undefined> {
  if (!hasNewAlbums || !capsApply(env)) return undefined;
  op();
  const max = await galleryCap(env, tenantId);
  const room = galleryRoom({ count: existing, max });
  return Number.isFinite(room) ? room : undefined;
}

/** Whether a run could create the folders that the cap left out (the cap was raised or removed). */
export async function capWasLifted({
  env,
  tenantId,
  op,
}: SyncRun): Promise<boolean> {
  op(2);
  const { count, max } = await galleryUsage(env, tenantId);
  return max === null || count < max;
}

/** The persistent note: set while a finished run left albums out, cleared by one that leaves none. */
export async function recordCapped(
  { env, tenantId, op }: SyncRun,
  capped: number,
  wasPending: boolean,
): Promise<void> {
  if (capped > 0)
    await putSetting(
      env,
      tenantId,
      SETTINGS_KEYS.syncCapped,
      String(capped),
      op,
    );
  else if (wasPending)
    await dropSetting(env, tenantId, SETTINGS_KEYS.syncCapped, op);
}
