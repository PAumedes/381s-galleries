/**
 * The photo statements of one album (T7.2d split out of sync-album.ts): the
 * diff against the stored rows, the R2 queue of removed photos and the
 * versions, in the order that keeps every committed prefix consistent.
 */
import { and, eq, gte, inArray } from "drizzle-orm";
import { schema } from "../../db";
import { D1_IN_CHUNK, PHOTO_INSERT_ROWS } from "./d1-limits";
import { SETTINGS_KEYS } from "./settings";
import { graceElapsed } from "./sync-archive";
import {
  PENDING_DELETES_CAP,
  PENDING_DELETES_KEY,
  deleteEntriesFromR2,
  flushR2,
} from "./sync-state";
import { chunk, cmp, keyOf, photoFields } from "./sync-helpers";
import type { AlbumDraft, PhotoDraft } from "./sync-helpers";
import { cacheEntry } from "./image-source";
import { versionStatements } from "./sync-version-rows";
import type { VersionState, VersionTarget } from "./sync-version-rows";
import type { BatchItem, Db, Row, SyncResult, SyncRun } from "./sync-types";

/** State shared by the per-album steps of one reconcile pass. */
export interface AlbumPass {
  result: SyncResult;
  syncedAt: string;
  takenSlugs: Set<string>;
  /** Slug chosen for the gallery insert in flight (released again if the create fails on a folder conflict). */
  lastSlug?: string;
  /** Removed photo ids whose R2 keys still need deleting (persisted with the row deletes). */
  pendingIds: string[];
  /** Rounds and version rows of the versioned galleries of this run (T6.53b). */
  versions: Map<string, VersionState>;
  /** Galleries this run may still create (the tenant's cap, T7.7); absent = no cap. */
  room?: number;
}

/** New photos: capture time first (dated before undated), then name, then set. */
const freshOrder = (x: PhotoDraft, y: PhotoDraft) =>
  (x.highres.takenAt && y.highres.takenAt
    ? cmp(x.highres.takenAt, y.highres.takenAt)
    : x.highres.takenAt
      ? -1
      : y.highres.takenAt
        ? 1
        : 0) ||
  cmp(x.baseName, y.baseName) ||
  cmp(x.setName, y.setName);

/**
 * Diffs an album's photos against its rows: returns the new drafts, the
 * update statements, and the rows to delete (grace over) or mark missing.
 * Counts photos.updated as it goes.
 */
function diffPhotos(
  { db, now, tenantId }: SyncRun,
  { result }: AlbumPass,
  a: AlbumDraft,
  rows: Row[],
) {
  const rowByKey = new Map(rows.map((r) => [keyOf(r.setName, r.baseName), r]));
  const wanted = new Set<string>();
  const fresh: PhotoDraft[] = [];
  const updates: BatchItem[] = [];
  let changed = 0;
  for (const p of a.photos) {
    const k = keyOf(p.setName, p.baseName);
    wanted.add(k);
    const row = rowByKey.get(k);
    if (!row) {
      fresh.push(p);
      continue;
    }
    const f = photoFields(p);
    const differs = (Object.keys(f) as (keyof typeof f)[]).some(
      (c) => row[c] !== f[c],
    );
    if (differs) {
      result.photos.updated++;
      changed++;
    }
    if (differs || row.missingSince !== null)
      updates.push(
        db
          .update(schema.photos)
          .set({ ...f, missingSince: null })
          .where(
            and(
              eq(schema.photos.tenantId, tenantId),
              eq(schema.photos.id, row.id),
            ),
          ),
      );
  }
  const gone = rows.filter((r) => !wanted.has(keyOf(r.setName, r.baseName)));
  return {
    fresh,
    updates,
    changed,
    toDelete: gone.filter((r) => graceElapsed(now, r.missingSince)),
    toMark: gone.filter((r) => r.missingSince === null),
  };
}

/** Marks the gallery as needing a cache warm (warm-after-sync.ts); renewed by every sync that changes photos. */
const warmMarker = (
  db: Db,
  tenantId: string,
  galleryId: string,
  syncedAt: string,
) => {
  const key = SETTINGS_KEYS.warmPendingPrefix + galleryId;
  return db
    .insert(schema.settings)
    .values({ tenantId, key, value: syncedAt })
    .onConflictDoUpdate({
      target: [schema.settings.tenantId, schema.settings.key],
      set: { value: syncedAt },
    });
};

/** Persists the removed photo ids in the same batch as the row deletes: they survive any later failure. */
function pendingDeletesStmt(
  db: Db,
  tenantId: string,
  pass: AlbumPass,
  goneIds: string[],
) {
  pass.pendingIds = [...new Set([...pass.pendingIds, ...goneIds])].slice(
    -PENDING_DELETES_CAP,
  );
  const value = JSON.stringify(pass.pendingIds);
  return db
    .insert(schema.settings)
    .values({ tenantId, key: PENDING_DELETES_KEY, value })
    .onConflictDoUpdate({
      target: [schema.settings.tenantId, schema.settings.key],
      set: { value },
    });
}

/** Inserts for the new photos, in capture order, appended after the existing sort values. */
function insertPhotoStmts(
  db: Db,
  tenantId: string,
  galleryId: string,
  fresh: PhotoDraft[],
  rows: Row[],
  idOf: (p: PhotoDraft) => string,
): BatchItem[] {
  fresh.sort(freshOrder);
  let sort = rows.reduce((m, r) => Math.max(m, r.sort), -1) + 1;
  // D1 allows 100 bound parameters per statement (d1-limits.ts); a photo row binds 19 (tenant_id included).
  return chunk(fresh, PHOTO_INSERT_ROWS).map((part) =>
    db.insert(schema.photos).values(
      part.map((p) => ({
        id: idOf(p),
        tenantId,
        galleryId,
        ...photoFields(p),
        sort: sort++,
      })),
    ),
  );
}

/** The album's photos with their row ids (existing rows by name, new ones from `freshIds`). */
function versionTargets(
  a: AlbumDraft,
  rows: Row[],
  freshIds: Map<PhotoDraft, string>,
): VersionTarget[] {
  const idByKey = new Map(
    rows.map((r) => [keyOf(r.setName, r.baseName), r.id]),
  );
  return a.photos.map((draft) => ({
    draft,
    photoId:
      freshIds.get(draft) ?? idByKey.get(keyOf(draft.setName, draft.baseName))!,
  }));
}

/**
 * R2 entries of the version rows >= 2 that an album without versioning still
 * holds (switched OFF after they existed): read before the photo delete
 * cascades them away. ONE read per album (bounded by its own version rows, a
 * count independent of how many photos go), only when a photo is removed.
 */
async function storedVersionEntries(
  { db, op, tenantId }: SyncRun,
  galleryId: string,
  goneIds: string[],
): Promise<string[]> {
  if (goneIds.length === 0) return [];
  const V = schema.photoVersions;
  op();
  const rows = await db
    .select({ id: V.photoId, version: V.version })
    .from(V)
    .where(
      and(
        eq(V.tenantId, tenantId),
        eq(V.galleryId, galleryId),
        gte(V.version, 2),
      ),
    );
  const gone = new Set(goneIds);
  return rows
    .filter((r) => gone.has(r.id))
    .map((r) => cacheEntry(r.id, r.version));
}

/**
 * Queues the removed entries in `r2_pending_deletes` (the statement joins the
 * row-delete batch). When the list would pass its cap nothing is dropped: the
 * persisted list is flushed from R2, then the new entries are deleted in
 * bounded calls inside the run's budget (cache objects only, so doing it before
 * the row delete is harmless). Returns null when R2 would not take them: the
 * caller then keeps this album's removals for the next run (the rows still
 * name every key), so an R2 outage never stops the sync.
 */
async function queueGone(
  run: SyncRun,
  pass: AlbumPass,
  entries: string[],
): Promise<BatchItem[] | null> {
  const all = [...new Set([...pass.pendingIds, ...entries])];
  if (all.length <= PENDING_DELETES_CAP)
    return [pendingDeletesStmt(run.db, run.tenantId, pass, entries)];
  pass.pendingIds = await flushR2(
    run.env,
    run.tenantId,
    run.op,
    pass.pendingIds,
  );
  if (pass.pendingIds.length) return null;
  const fresh = [...new Set(entries)];
  if (
    (await deleteEntriesFromR2(run.env, run.tenantId, run.op, fresh)) <
    fresh.length
  )
    return null;
  return [];
}

/** R2 entries of the versions >= 2 of removed photos (read now: the rows cascade away with them). */
function goneVersionEntries(
  vstate: VersionState | undefined,
  goneIds: string[],
): string[] {
  if (!vstate || goneIds.length === 0) return [];
  const gone = new Set(goneIds);
  return vstate.versions
    .filter((v) => gone.has(v.photoId) && v.version >= 2)
    .map((v) => cacheEntry(v.photoId, v.version));
}

/**
 * The photo statements for one album, in the order that keeps every committed
 * prefix consistent: pending-R2 ids, deletes, marks, updates, inserts.
 */
export async function photoStatements(
  run: SyncRun,
  pass: AlbumPass,
  a: AlbumDraft,
  rows: Row[],
  galleryId: string,
  vstate: VersionState | undefined,
): Promise<BatchItem[]> {
  const { db, tenantId } = run;
  const { result, syncedAt } = pass;
  const { fresh, updates, changed, toDelete, toMark } = diffPhotos(
    run,
    pass,
    a,
    rows,
  );
  const stmts: BatchItem[] = [];
  const freshIds = new Map(fresh.map((p) => [p, crypto.randomUUID()]));
  const targets = vstate ? versionTargets(a, rows, freshIds) : [];
  const build = (deferExpiry: boolean) =>
    vstate
      ? versionStatements(
          run,
          galleryId,
          syncedAt,
          targets,
          vstate,
          deferExpiry,
        )
      : { before: [], after: [], goneEntries: [] };
  let goneIds = toDelete.map((r) => r.id);
  let versions = build(false);
  // R2 keys to delete: the removed photos' (and, in versioned albums, every
  // version's: `<id>/v<N>/...`) plus those of version rows deleted after their grace.
  const goneEntries = [
    ...goneIds,
    ...(vstate
      ? goneVersionEntries(vstate, goneIds)
      : await storedVersionEntries(run, galleryId, goneIds)),
    ...versions.goneEntries,
  ];
  if (goneEntries.length) {
    const queued = await queueGone(run, pass, goneEntries);
    if (queued) stmts.push(...queued);
    else {
      // R2 would not take the keys: keep every removal (photo rows and version
      // rows past their grace) for the next run; the sync of the rest goes on.
      console.error(
        "sync: R2 cleanup deferred, removals kept for the next run",
      );
      goneIds = [];
      versions = build(true);
    }
  }
  result.photos.removed += goneIds.length;
  result.photos.added += fresh.length;
  for (const ids of chunk(goneIds, D1_IN_CHUNK))
    stmts.push(
      db
        .delete(schema.photos)
        .where(
          and(
            eq(schema.photos.tenantId, tenantId),
            inArray(schema.photos.id, ids),
          ),
        ),
    );
  for (const ids of chunk(
    toMark.map((r) => r.id),
    D1_IN_CHUNK,
  ))
    stmts.push(
      db
        .update(schema.photos)
        .set({ missingSince: syncedAt })
        .where(
          and(
            eq(schema.photos.tenantId, tenantId),
            inArray(schema.photos.id, ids),
          ),
        ),
    );
  stmts.push(...versions.before, ...updates);
  if (fresh.length || changed)
    stmts.push(warmMarker(db, tenantId, galleryId, syncedAt));
  stmts.push(
    ...insertPhotoStmts(db, tenantId, galleryId, fresh, rows, (p) =>
      freshIds.get(p)!,
    ),
    ...versions.after,
  );
  return stmts;
}
