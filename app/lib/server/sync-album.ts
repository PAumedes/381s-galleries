import { and, eq } from "drizzle-orm";
import { schema } from "../../db";
import { uniqueSlug } from "./slug";
import { SLUG_TAKEN_TRIGGER_MESSAGE, allSlugs } from "./slug-namespace";
import { SYNC_CONFLICT_ATTEMPTS_MAX } from "./d1-limits";
import { flushBatches } from "./sync-state";
import { photoStatements } from "./sync-photo-statements";
import type { AlbumPass } from "./sync-photo-statements";
import { capIssues, issueCmp, nfc, parseFolderDate } from "./sync-helpers";
import type { AlbumDraft } from "./sync-helpers";
import type { VersionState } from "./sync-version-rows";
import type { BatchItem, GalleryRow, Row, SyncRun } from "./sync-types";

/** Per-album reconcile: gallery row and photo statements from the scanned state. */
/** Count of ops against the Cloudflare-services subrequest pool (D1/R2). */

export type { AlbumPass };

/** The status an existing gallery returns to: only galleries sync itself archived come back; an admin-archived one stays archived. */
function restoreStatus(ex: GalleryRow) {
  return ex.archivedBySync && ex.status === "archived"
    ? (ex.archivedPrevStatus ?? "draft")
    : undefined;
}

/** The update of an existing gallery row after a sync (lastSyncedAt, issues, un-missing, un-archive). */
function updateGalleryStmt(
  { db, tenantId }: SyncRun,
  syncedAt: string,
  a: AlbumDraft,
  ex: GalleryRow,
  issuesJson: string,
  restore: GalleryRow["status"] | undefined,
) {
  return db
    .update(schema.galleries)
    .set({
      syncIssuesJson: issuesJson,
      driveModifiedAt: a.folder.modifiedTime,
      lastSyncedAt: syncedAt,
      folderMissingSince: null,
      ...(ex.archivedBySync
        ? {
            archivedBySync: false,
            archivedPrevStatus: null,
            ...(restore ? { status: restore } : {}),
          }
        : {}),
    })
    .where(
      and(
        eq(schema.galleries.tenantId, tenantId),
        eq(schema.galleries.id, ex.id),
      ),
    );
}

function insertGalleryStmt(
  { env, db, tenantId }: SyncRun,
  pass: AlbumPass,
  a: AlbumDraft,
  galleryId: string,
  issuesJson: string,
) {
  const full = nfc(a.folder.name);
  const { title, eventDate } = parseFolderDate(full);
  const slug = uniqueSlug(full, pass.takenSlugs);
  pass.lastSlug = slug;
  return db.insert(schema.galleries).values({
    id: galleryId,
    tenantId,
    driveFolderId: a.folder.id,
    slug,
    title,
    eventDate,
    status: env.DRIVE_MODE === "mock" ? "published" : "draft",
    mode: a.hasWm ? "proofing" : "delivery",
    syncIssuesJson: issuesJson,
    driveModifiedAt: a.folder.modifiedTime,
    lastSyncedAt: pass.syncedAt,
  });
}

/**
 * The gallery-row statement(s) for one album: an update of an existing
 * gallery (only when something changed, or it must come back from a missing /
 * sync-archived state) or the insert of a new one.
 */
function galleryStatements(
  run: SyncRun,
  pass: AlbumPass,
  a: AlbumDraft,
  ex: GalleryRow | undefined,
  galleryId: string,
  issuesJson: string,
): BatchItem[] {
  const { result, syncedAt } = pass;
  if (!ex) {
    result.galleries.created++;
    return [insertGalleryStmt(run, pass, a, galleryId, issuesJson)];
  }
  const restore = restoreStatus(ex);
  // The admin owns the gallery mode: sync never changes it for an
  // existing gallery (switching to proofing would silently disable a
  // client's downloads). Only new galleries get a default from the
  // presence of preview-wm. A proofing gallery that loses its
  // preview-wm files 404s (admin sees "falta preview-wm").
  const changed =
    ex.syncIssuesJson !== issuesJson ||
    ex.driveModifiedAt !== a.folder.modifiedTime ||
    restore !== undefined;
  if (changed) result.galleries.updated++;
  return changed || ex.folderMissingSince !== null || ex.archivedBySync
    ? [updateGalleryStmt(run, syncedAt, a, ex, issuesJson, restore)]
    : [];
}

const errorText = (e: unknown) => String(e instanceof Error ? e.message : e);
const errorTexts = (err: unknown) => [
  errorText(err),
  errorText(err instanceof Error ? err.cause : ""),
];

/** True when D1 aborted with the namespace trigger (a client took the slug after our snapshot). */
export function isSlugTakenError(err: unknown): boolean {
  return errorTexts(err).some((m) => m.includes(SLUG_TAKEN_TRIGGER_MESSAGE));
}

/**
 * True when D1 refused a new gallery because its Drive folder is already
 * bound: `galleries.drive_folder_id` is unique across ALL tenants, and this
 * run only ever reads its own rows, so the owner is another tenant. Detected
 * from the failed insert (no cross-tenant read, no extra query).
 */
export function isFolderTakenError(err: unknown): boolean {
  return errorTexts(err).some((m) =>
    m.includes("UNIQUE constraint failed: galleries.drive_folder_id"),
  );
}

const EMPTY: VersionState = { rounds: [], versions: [] };

/** Writes one album; "conflict" when its folder belongs to a gallery of another tenant (nothing was written: the create batch is atomic). */
async function tryWrite(
  run: SyncRun,
  pass: AlbumPass,
  a: AlbumDraft,
  ex: GalleryRow | undefined,
  rows: Row[],
): Promise<"ok" | "conflict"> {
  try {
    await writeAlbum(run, pass, a, ex, rows);
    return "ok";
  } catch (err) {
    if (!ex && isFolderTakenError(err)) return "conflict";
    throw err;
  }
}

/** Writes one album: gallery row first, then (unless high-res is empty) its photo diff. */
export async function syncAlbum(
  run: SyncRun,
  pass: AlbumPass,
  a: AlbumDraft,
  ex: GalleryRow | undefined,
  rows: Row[],
): Promise<void> {
  if (!ex && pass.room !== undefined && pass.room <= 0) {
    pass.result.capped = (pass.result.capped ?? 0) + 1;
    return;
  }
  if (!ex && (pass.result.conflicts ?? 0) >= SYNC_CONFLICT_ATTEMPTS_MAX) return; // over the cap: left for the next run (the conflict note keeps it coming)
  const before = structuredClone(pass.result);
  const pendingBefore = pass.pendingIds;
  const undo = () => {
    Object.assign(pass.result, before);
    pass.pendingIds = pendingBefore;
  };
  let outcome: "ok" | "conflict";
  try {
    outcome = await tryWrite(run, pass, a, ex, rows);
  } catch (err) {
    if (ex || !isSlugTakenError(err)) throw err;
    // The create batch is atomic, so nothing was written: re-read the slugs
    // (a client appeared after the snapshot), undo the counters, retry once.
    run.op(2);
    for (const s of await allSlugs(run.env as Env, run.tenantId))
      pass.takenSlugs.add(s);
    undo();
    outcome = await tryWrite(run, pass, a, ex, rows);
  }
  if (outcome === "ok" && !ex && pass.room !== undefined) pass.room--;
  if (outcome === "conflict") {
    undo();
    // Nothing was created: the slug it reserved is free for the next album.
    if (pass.lastSlug) pass.takenSlugs.delete(pass.lastSlug);
    pass.result.conflicts = (pass.result.conflicts ?? 0) + 1;
    console.error("sync: album skipped, its folder is bound to another tenant");
  }
}

async function writeAlbum(
  run: SyncRun,
  pass: AlbumPass,
  a: AlbumDraft,
  ex: GalleryRow | undefined,
  rows: Row[],
): Promise<void> {
  const galleryId = ex?.id ?? crypto.randomUUID();
  // High-res folder missing/renamed/empty while the gallery has photos:
  // most likely a transient state (e.g. Capture One re-export). Touch nothing.
  const highresEmpty = a.photos.length === 0 && rows.length > 0;
  if (highresEmpty) {
    a.issues.push({ type: "highres_empty", set: null, name: "high-res" });
    a.issues.sort(issueCmp);
  }
  const issuesJson = capIssues(a.issues);
  pass.result.issues += a.issues.length;
  const stmts = galleryStatements(run, pass, a, ex, galleryId, issuesJson);
  if (!highresEmpty)
    stmts.push(
      ...(await photoStatements(
        run,
        pass,
        a,
        rows,
        galleryId,
        ex?.versioning ? (pass.versions.get(galleryId) ?? EMPTY) : undefined,
      )),
    );
  await flushBatches(run, stmts);
}
