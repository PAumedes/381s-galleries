/**
 * Deleting a gallery deletes ALL data associated with it (owner decision, PLAN
 * 4 and 6); the only thing kept is the Drive folder id in `ignored_folders`
 * (+ when), so the next sync does not re-create the gallery.
 *
 * Order (each step is safe to repeat, so a failure anywhere is just retried):
 *  1. take the sync lock (a running sync would insert photos for a gallery that
 *     is going away; the delete simply refuses with "busy");
 *  2. MARK: archive + hide from the home page + write the tombstone. From here
 *     the public routes 404, the warm cron skips it (archived) and sync skips
 *     the folder, so nothing refills R2 or re-adds photos;
 *  3. R2 first: the ids in `settings.r2_pending_deletes` (photos sync already
 *     removed; their cache keys were still waiting) are flushed first. The
 *     list does not record which gallery they came from, so ALL of them are
 *     cleaned: they are orphans by definition (no photo row), and sync would
 *     delete them on its next run anyway. Then, for this gallery: the cache keys are `<photo id>/<variant>` (images.ts), so they
 *     are known from the photo rows; deleted in calls of <= 1000 keys. If the
 *     D1 step then fails, the keys are gone and the gallery is merely still
 *     marked: re-submitting finishes (or "Continuar eliminación" in the list) (the reverse order would orphan objects
 *     whose ids can no longer be found). Past `r2CallsMax` calls per request
 *     (Workers Free allows 50 subrequests) the cleaned photo rows are dropped
 *     and "continue" is returned: the admin re-submits;
 *  4. one atomic D1 batch deletes every row tied to the gallery.
 * Known limit: a request that already passed the access checks (a `/img`
 * cache fill, a warm run that started before the mark) can `put` an object
 * after the R2 delete; its key is `<photo id>/...` and the photo row is gone,
 * so it is an unreachable orphan (never served: the route 404s). Documented in
 * PLAN 6; it is not swept (no list calls).
 * Drive is never touched (the app only reads it) and neither is the studio logo.
 */
import { and, eq, gte, sql } from "drizzle-orm";
import { nowIso, schema } from "../../db";
import { safeEqual } from "./auth";
import { cacheEntry } from "./image-source";
import { entriesPerDeleteCall, entryKeys } from "./r2-keys";
import { shortMac } from "./crypto";
import { forTenant } from "./tenant-db";
import { resetChangesToken } from "./sync-state";
import {
  deleteTenantSetting,
  getTenantSetting,
  putTenantSetting,
  SETTINGS_KEYS,
} from "./settings";

/** R2 delete calls per request: D1 + R2 calls share the 50-subrequest Workers Free limit. */
export const R2_CALLS_PER_REQUEST = 25;
const LOCK_MS = 5 * 60_000;

/**
 * Every table with rows tied to a gallery, with the statement that deletes
 * them (`?1` = gallery id, `?2` = tenant id: every statement names its tenant,
 * T7.2b). The guard test introspects the migrated schema
 * and fails if a table with a gallery/photo/visitor reference is missing here
 * or in EXEMPT_TABLES. Order: children before parents.
 */
export const DELETE_STATEMENTS = {
  // Keys embed the gallery id (`pin:<ip>:<id>`, `pinG:<id>`, `dl:`, `img:`...);
  // `dlj:<jti>` counters carry no gallery id: found through the download rows,
  // so this must run before `downloads` is deleted.
  rate_limits: `DELETE FROM rate_limits WHERE tenant_id = ?2 AND (instr(key, ?1) > 0
    OR key IN (SELECT 'dlj:' || token_id FROM downloads WHERE tenant_id = ?2 AND gallery_id = ?1 AND token_id IS NOT NULL))`,
  favorites: "DELETE FROM favorites WHERE tenant_id = ?2 AND gallery_id = ?1",
  // Approvals (T6.53f): also reached by the FK cascades; before visitors and versions.
  photo_approvals:
    "DELETE FROM photo_approvals WHERE tenant_id = ?2 AND gallery_id = ?1",
  downloads: "DELETE FROM downloads WHERE tenant_id = ?2 AND gallery_id = ?1",
  gallery_views:
    "DELETE FROM gallery_views WHERE tenant_id = ?2 AND gallery_id = ?1",
  visitors: "DELETE FROM visitors WHERE tenant_id = ?2 AND gallery_id = ?1",
  // Versions and rounds (T6.53a): also reached by the FK cascades, deleted
  // explicitly so the data rule never rests on the cascade alone.
  photo_versions:
    "DELETE FROM photo_versions WHERE tenant_id = ?2 AND gallery_id = ?1",
  delivery_rounds:
    "DELETE FROM delivery_rounds WHERE tenant_id = ?2 AND gallery_id = ?1",
  photos: "DELETE FROM photos WHERE tenant_id = ?2 AND gallery_id = ?1",
  galleries: "DELETE FROM galleries WHERE tenant_id = ?2 AND id = ?1",
} as const;

export const GALLERY_TABLES = Object.keys(DELETE_STATEMENTS);

/** Tables that are deliberately NOT emptied by a gallery deletion, with the reason. */
export const EXEMPT_TABLES: Record<string, string> = {
  settings:
    "Tenant-wide configuration (Drive root, logo, tokens): not gallery data (only the gallery's own warm rows go).",
  ignored_folders:
    "The tombstones themselves: only a Drive folder id and a date, kept on purpose.",
};

export type DeleteOutcome = "deleted" | "continue" | "busy" | "not_found";

export interface DeleteOptions {
  /** R2 delete calls allowed in this request (default R2_CALLS_PER_REQUEST). */
  r2CallsMax?: number;
}

async function takeSyncLock(
  env: Env,
  tenantId: string,
): Promise<string | null> {
  const tdb = forTenant(env, tenantId);
  const value = `${nowIso(new Date(Date.now() + LOCK_MS))}|${crypto.randomUUID()}`;
  const got = await tdb
    .prepare(
      "INSERT INTO settings (tenant_id, key, value) VALUES (?1, ?2, ?3) ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value WHERE settings.value < ?4",
    )
    .bind(tenantId, SETTINGS_KEYS.syncLock, value, nowIso())
    .run();
  return got.meta.changes ? value : null;
}

async function releaseSyncLock(env: Env, tenantId: string, value: string) {
  const tdb = forTenant(env, tenantId);
  await tdb
    .prepare(
      "DELETE FROM settings WHERE tenant_id = ?1 AND key = ?2 AND value = ?3",
    )
    .bind(tenantId, SETTINGS_KEYS.syncLock, value)
    .run();
}

const chunk = <T>(a: T[], n: number): T[][] =>
  Array.from({ length: Math.ceil(a.length / n) }, (_, i) =>
    a.slice(i * n, (i + 1) * n),
  );

/** The R2 keys of cache entries: under the tenant's prefix, plus the legacy ones for tenant #1. */
const r2Keys = (tenantId: string, ids: string[]) =>
  ids.flatMap((id) => entryKeys(tenantId, id));

/** The R2 entries (`<id>` or `<id>/v<N>`) still waiting to be deleted. */
export async function readPending(
  env: Pick<Env, "DB">,
  tenantId: string,
): Promise<string[]> {
  try {
    const v: unknown = JSON.parse(
      (await getTenantSetting(env, tenantId, SETTINGS_KEYS.r2PendingDeletes)) ??
        "[]",
    );
    return Array.isArray(v)
      ? [...new Set(v.filter((x): x is string => typeof x === "string"))]
      : [];
  } catch {
    return [];
  }
}

export async function deleteGallery(
  env: Env,
  tenantId: string,
  galleryId: string,
  opts: DeleteOptions = {},
): Promise<DeleteOutcome> {
  const lock = await takeSyncLock(env, tenantId);
  if (!lock) return "busy";
  try {
    return await deleteLocked(env, tenantId, galleryId, opts);
  } finally {
    await releaseSyncLock(env, tenantId, lock);
  }
}

/** Archives the gallery and tombstones its Drive folder so sync never re-imports it. */
async function archiveAndTombstone(
  env: Env,
  tenantId: string,
  galleryId: string,
  folder: string,
) {
  const tdb = forTenant(env, tenantId);
  await tdb.batch([
    tdb
      .prepare(
        "UPDATE galleries SET status = 'archived', show_on_home = 0, archived_by_sync = 0, archived_prev_status = NULL WHERE tenant_id = ?2 AND id = ?1",
      )
      .bind(galleryId, tenantId),
    tdb
      .prepare(
        "INSERT OR IGNORE INTO ignored_folders (tenant_id, drive_folder_id, deleted_at) VALUES (?1, ?2, ?3)",
      )
      .bind(tenantId, folder, nowIso()),
  ]);
}

/**
 * Finishes the R2 deletes an earlier sync left pending, within the call budget.
 * Returns the calls left, or null when the budget ran out first (progress saved).
 */
async function drainPendingR2(
  env: Env,
  tenantId: string,
  calls: number,
): Promise<number | null> {
  const pending = await readPending(env, tenantId);
  if (!pending.length) return calls;
  const parts = chunk(pending, entriesPerDeleteCall(tenantId));
  const take = parts.slice(0, calls);
  for (const part of take) await env.CACHE.delete(r2Keys(tenantId, part));
  if (take.length < parts.length) {
    await putTenantSetting(
      env,
      tenantId,
      SETTINGS_KEYS.r2PendingDeletes,
      JSON.stringify(parts.slice(take.length).flat()),
    );
    return null;
  }
  await deleteTenantSetting(env, tenantId, SETTINGS_KEYS.r2PendingDeletes);
  return calls - take.length;
}

/**
 * Albums with version rows >= 2 (even if versioning was switched off since): deletes the R2 objects of every version >= 2 (`<id>/v<N>/...`,
 * read from `photo_versions` before the rows cascade away), in the same batches
 * and call budget as the photo keys. Progress is the version rows already
 * cleaned, which are dropped, so a resumed run does not repeat them. Returns
 * the calls left, or null when the budget ran out first.
 */
async function purgeVersionCaches(
  env: Env,
  tenantId: string,
  galleryId: string,
  calls: number,
): Promise<number | null> {
  const tdb = forTenant(env, tenantId);
  const V = schema.photoVersions;
  const entries = (
    await tdb.db
      .select({ id: V.photoId, version: V.version })
      .from(V)
      .where(
        and(
          eq(V.tenantId, tenantId),
          eq(V.galleryId, galleryId),
          gte(V.version, 2),
        ),
      )
      .orderBy(V.photoId, V.version)
  ).map((r) => cacheEntry(r.id, r.version));
  const parts = chunk(entries, entriesPerDeleteCall(tenantId));
  const now = parts.slice(0, calls);
  for (const part of now) await env.CACHE.delete(r2Keys(tenantId, part));
  const cleaned = now.reduce((n, p) => n + p.length, 0);
  if (cleaned > 0)
    await tdb
      .prepare(
        "DELETE FROM photo_versions WHERE tenant_id = ?3 AND rowid IN (SELECT rowid FROM photo_versions WHERE tenant_id = ?3 AND gallery_id = ?1 AND version >= 2 ORDER BY photo_id, version LIMIT ?2)",
      )
      .bind(galleryId, cleaned, tenantId)
      .run();
  return now.length < parts.length ? null : calls - now.length;
}

/**
 * Deletes the gallery's cached R2 objects, within the call budget. Returns
 * false when some remain (the photo rows already cleaned are dropped as progress).
 */
async function purgePhotoCaches(
  env: Env,
  tenantId: string,
  galleryId: string,
  calls: number,
): Promise<boolean> {
  const tdb = forTenant(env, tenantId);
  const ids = (
    await tdb.db
      .select({ id: schema.photos.id })
      .from(schema.photos)
      .where(
        and(
          eq(schema.photos.tenantId, tenantId),
          eq(schema.photos.galleryId, galleryId),
        ),
      )
      .orderBy(schema.photos.id)
  ).map((p) => p.id);
  const parts = chunk(ids, entriesPerDeleteCall(tenantId));
  const now = parts.slice(0, calls);
  for (const part of now) await env.CACHE.delete(r2Keys(tenantId, part));
  if (now.length >= parts.length) return true;
  // Progress: drop the photo rows whose cache is already gone (same order as `ids`).
  const cleaned = now.reduce((n, p) => n + p.length, 0);
  if (cleaned > 0)
    await tdb
      .prepare(
        "DELETE FROM photos WHERE tenant_id = ?3 AND id IN (SELECT id FROM photos WHERE tenant_id = ?3 AND gallery_id = ?1 ORDER BY id LIMIT ?2)",
      )
      .bind(galleryId, cleaned, tenantId)
      .run();
  return false;
}

/** The final batch: every per-gallery row, plus its (otherwise exempt) settings rows. */
async function deleteGalleryRows(
  env: Env,
  tenantId: string,
  galleryId: string,
) {
  const tdb = forTenant(env, tenantId);
  const settingsRow = (key: string) =>
    tdb
      .prepare("DELETE FROM settings WHERE tenant_id = ?1 AND key = ?2")
      .bind(tenantId, key);
  await tdb.batch([
    ...Object.values(DELETE_STATEMENTS).map((s) =>
      tdb.prepare(s).bind(galleryId, tenantId),
    ),
    settingsRow(SETTINGS_KEYS.warmCursorPrefix + galleryId),
    settingsRow(SETTINGS_KEYS.warmPendingPrefix + galleryId),
  ]);
}

async function deleteLocked(
  env: Env,
  tenantId: string,
  galleryId: string,
  { r2CallsMax = R2_CALLS_PER_REQUEST }: DeleteOptions,
): Promise<DeleteOutcome> {
  const tdb = forTenant(env, tenantId);
  const [g] = await tdb.db
    .select({
      folder: schema.galleries.driveFolderId,
      // Whatever the flag says now: rows of versions >= 2 outlive a switch-off.
      hasVersions: sql<number>`exists (select 1 from photo_versions pv where pv.tenant_id = galleries.tenant_id and pv.gallery_id = galleries.id and pv.version >= 2)`,
    })
    .from(schema.galleries)
    .where(
      and(
        eq(schema.galleries.tenantId, tenantId),
        eq(schema.galleries.id, galleryId),
      ),
    );
  if (!g) return "not_found";
  await archiveAndTombstone(env, tenantId, galleryId, g.folder);

  let calls = await drainPendingR2(env, tenantId, Math.max(0, r2CallsMax));
  if (calls === null) return "continue";
  if (g.hasVersions) {
    calls = await purgeVersionCaches(env, tenantId, galleryId, calls);
    if (calls === null) return "continue";
  }
  if (!(await purgePhotoCaches(env, tenantId, galleryId, calls)))
    return "continue";
  await deleteGalleryRows(env, tenantId, galleryId);
  return "deleted";
}

export interface IgnoredFolder {
  driveFolderId: string;
  deletedAt: string;
}

/**
 * Opaque, stable, non-reversible handle for a tombstoned folder: the browser
 * never sees the Drive id (CLAUDE.md), only this HMAC (SESSION_SECRET).
 */
export const folderHandle = (
  env: Pick<Env, "SESSION_SECRET">,
  driveFolderId: string,
) => shortMac(env.SESSION_SECRET, `ignored-folder:${driveFolderId}`);

/** The tenant's tombstoned folders whose deletion is complete (no gallery row of the tenant left), newest first. */
export async function ignoredFolders(
  env: Env,
  tenantId: string,
): Promise<IgnoredFolder[]> {
  const t = schema.ignoredFolders;
  return forTenant(env, tenantId)
    .db.select({ driveFolderId: t.driveFolderId, deletedAt: t.deletedAt })
    .from(t)
    .where(
      and(
        eq(t.tenantId, tenantId),
        sql`NOT EXISTS (SELECT 1 FROM galleries WHERE galleries.tenant_id = ${t.tenantId} AND galleries.drive_folder_id = ${t.driveFolderId})`,
      ),
    )
    .orderBy(sql`${t.deletedAt} DESC`, t.driveFolderId);
}

/** Every folder id the tenant tombstoned, including deletions still in progress (its sync skips all of them). */
export async function ignoredFolderIds(
  env: Env,
  tenantId: string,
): Promise<Set<string>> {
  const rows = await forTenant(env, tenantId)
    .db.select({ id: schema.ignoredFolders.driveFolderId })
    .from(schema.ignoredFolders)
    .where(eq(schema.ignoredFolders.tenantId, tenantId));
  return new Set(rows.map((r) => r.id));
}

/** Resolve a handle to the tenant's tombstoned folder id (every candidate compared in constant time); undefined = unknown. */
async function folderForHandle(
  env: Env,
  tenantId: string,
  handle: string,
): Promise<string | undefined> {
  let found: string | undefined;
  for (const f of await ignoredFolders(env, tenantId))
    if (safeEqual(await folderHandle(env, f.driveFolderId), handle))
      found = f.driveFolderId;
  return found;
}

/** "Volver a incluir" as the browser asks for it: by opaque handle. False (no-op) for an unknown handle. */
export async function reincludeByHandle(
  env: Env,
  tenantId: string,
  handle: string,
): Promise<boolean> {
  const folder = await folderForHandle(env, tenantId, handle);
  return folder !== undefined && (await reincludeFolder(env, tenantId, folder));
}

/**
 * "Volver a incluir": forget a tombstone so the next sync re-creates the
 * gallery. The stored change token is cleared too: a non-forced sync with a
 * valid token only looks at what changed in Drive, and nothing has changed in
 * the folder, so it would never come back on its own. False when nothing was removed.
 */
export async function reincludeFolder(
  env: Env,
  tenantId: string,
  driveFolderId: string,
): Promise<boolean> {
  const res = await forTenant(env, tenantId)
    .prepare(
      "DELETE FROM ignored_folders WHERE tenant_id = ?1 AND drive_folder_id = ?2 AND NOT EXISTS (SELECT 1 FROM galleries WHERE galleries.tenant_id = ignored_folders.tenant_id AND galleries.drive_folder_id = ignored_folders.drive_folder_id)",
    )
    .bind(tenantId, driveFolderId)
    .run();
  if (res.meta.changes === 0) return false;
  await resetChangesToken(env, tenantId);
  return true;
}

/** True while a gallery is being deleted (tombstoned but its row still exists). */
export async function isDeleting(
  env: Env,
  tenantId: string,
  driveFolderId: string,
): Promise<boolean> {
  const tdb = forTenant(env, tenantId);
  const [r] = await tdb.db
    .select({ id: schema.ignoredFolders.driveFolderId })
    .from(schema.ignoredFolders)
    .where(
      and(
        eq(schema.ignoredFolders.tenantId, tenantId),
        eq(schema.ignoredFolders.driveFolderId, driveFolderId),
      ),
    );
  return !!r;
}
