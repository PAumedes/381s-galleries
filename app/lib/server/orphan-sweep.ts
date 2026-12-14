/**
 * Orphan cache sweep (T6.59): a manual admin tool for R2 cache objects whose
 * photo is gone (`<photoId>/<variant>` and, from v2, `<photoId>/v<N>/<variant>`),
 * left behind before T6.55 or by a race the cleanup could not see. Their rows
 * are gone, so nothing else knows the keys: the bucket is LISTED, one bounded
 * page per request, and the owner runs a dry run first.
 *
 * Safety rules, each pinned by a test:
 *  - ALLOW-LIST: only keys that match `classifyCacheKey` (lowercase uuid, a
 *    known variant, optional `v2`..`v999`) are ever looked at; every other key
 *    (the logos under `brand/`, anything unknown or oddly shaped) is only
 *    counted as ignored and never touched.
 *  - A key is an orphan only when its photo has no `photos` row, or it is a
 *    v>=2 key and the photo has no `photo_versions` row for that version.
 *    Rows in grace (`missing_since`) still exist, so they protect their keys.
 *  - Entries still in `r2_pending_deletes` belong to the sync that queued them,
 *    and objects younger than SWEEP_MIN_AGE_MS may belong to a photo being
 *    added (a `/img` fill): both are "held", never deleted.
 *  - The delete pass trusts nothing from the scan: it lists again and, in the
 *    SAME request, re-reads D1 right before deleting (a photo created after the
 *    scan survives).
 *  - TENANTS (T7.3): keys carry their tenant, so a sweep lists ONLY
 *    `t/<tenantId>/` (`list({prefix})`) and looks the photos up in that tenant
 *    (`photos.tenant_id = ?`): a key under the prefix whose photo has no row in
 *    the tenant is the tenant's orphan, with no global lookup and no
 *    "unattributable" case. Another tenant's keys are never listed, named or
 *    deleted. The cursor is `<phase>:<R2 cursor>` (`r2-walk.ts`).
 *  - LEGACY keys (unprefixed; tenant #1 only, until the setup page's copy and
 *    delete-legacy steps have run): tenant #1's sweep ALSO walks the sixteen
 *    legacy prefixes (`r2-legacy.ts`), never any other tenant's. A legacy key
 *    with a photo row of tenant #1 is live (it is still read as a fallback); a
 *    v>=2 one without a `photo_versions` row is an orphan (the row proves the
 *    owner); a legacy key with NO photo row cannot be attributed by the key, so
 *    it is deleted only while tenant #1 is the ONLY tenant of the platform
 *    (`tenants LIMIT 2`, read once and only then); with two or more tenants it
 *    is "held". The copy step only copies keys that have a row, so it never
 *    depends on this rule. A failed or blank tenant throws before any delete.
 *  - Only R2 cache keys are deleted (exact keys, in calls of <= 1000). Drive is
 *    never touched and no D1 row is written here.
 * Budget per request: one R2 list call (<= 1000 keys) + at most
 * SWEEP_WORST_CASE_D1_QUERIES D1 queries + one R2 delete call per 1000 orphans,
 * all inside the Workers Free limits; the caller continues with the cursor.
 */
import {
  D1_FREE_QUERIES_PER_INVOCATION,
  D1_IN_CHUNK,
  INVOCATION_SAFETY,
} from "./d1-limits";
import { readPending } from "./gallery-delete";
import { cacheEntry } from "./image-source";
import { LEGACY_PREFIXES } from "./r2-legacy";
import {
  classifyCacheKey,
  hasLegacyKeys,
  R2_DELETE_MAX,
  tenantPrefix,
} from "./r2-keys";
import type { CacheKeyParts } from "./r2-keys";
import {
  nextWalkCursor,
  parseCounters,
  parseFormCursor,
  parseWalkCursor,
  WALK_CURSOR_MAX,
} from "./r2-walk";
import { chunk, placeholders } from "./sync-helpers";
import { forPlatform, forTenant } from "./tenant-db";

export { classifyCacheKey } from "./r2-keys";
export type { CacheKeyParts } from "./r2-keys";

/** Keys per R2 list call (the R2 maximum). */
export const SWEEP_LIST_LIMIT = 1000;
/** Objects younger than this are never orphans (a `/img` fill or warm of a photo being added). */
export const SWEEP_MIN_AGE_MS = 60 * 60_000;
/** A delete pass needs a scan that finished within this long (the owner saw its totals). */
export const SWEEP_SCAN_VALID_MS = 24 * 60 * 60_000;
/** Longest cursor accepted from a form (R2 cursors are short opaque strings). */
export const SWEEP_CURSOR_MAX = WALK_CURSOR_MAX;
/** pending-deletes read + tenant count (legacy walk only) + (photo lookups + version lookups) for the largest page, one id per key. */
export const SWEEP_WORST_CASE_D1_QUERIES =
  2 + 2 * Math.ceil(SWEEP_LIST_LIMIT / D1_IN_CHUNK);
if (
  SWEEP_WORST_CASE_D1_QUERIES >
  D1_FREE_QUERIES_PER_INVOCATION - INVOCATION_SAFETY
)
  throw new Error("orphan sweep page exceeds the D1 query budget");

export interface SweepTotals {
  /** Keys listed so far. */
  scanned: number;
  orphans: number;
  /** Bytes of the orphans (R2 reports every object's size). */
  bytes: number;
  /** Keys outside the allow-list: counted, never touched. */
  ignored: number;
  /** Keys of live photos' neighbours kept for now: too young or still pending. */
  held: number;
  deleted: number;
}

export const emptySweepTotals = (): SweepTotals => ({
  scanned: 0,
  orphans: 0,
  bytes: 0,
  ignored: 0,
  held: 0,
  deleted: 0,
});

/** Totals posted back by a form: never trusted, each field a safe non-negative integer or 0. */
export const parseSweepTotals = (raw: unknown): SweepTotals =>
  parseCounters(raw, emptySweepTotals());

/** Cursor posted back by a form: null = start; undefined = not acceptable. */
export const parseSweepCursor = parseFormCursor;

export interface SweepRequest {
  mode: "scan" | "delete";
  cursor: string | null;
  totals: SweepTotals;
  now?: Date;
  /** Keys per list call (tests only; default SWEEP_LIST_LIMIT). */
  listLimit?: number;
}

export interface SweepPage {
  totals: SweepTotals;
  /** Where the next request continues; null = the whole bucket was walked. */
  cursor: string | null;
}

type SweepEnv = Pick<Env, "DB" | "CACHE">;
type Listed = Pick<R2Object, "key" | "size" | "uploaded">;

/** Ids (of `ids`) that have a `photos` row IN THIS TENANT, in chunks under the bound-parameter limit. */
async function ownPhotoIds(
  env: SweepEnv,
  tenantId: string,
  ids: string[],
): Promise<Set<string>> {
  const own = new Set<string>();
  for (const part of chunk(ids, D1_IN_CHUNK)) {
    const { results } = await forTenant(env, tenantId)
      .prepare(
        `SELECT id FROM photos WHERE tenant_id = ?1 AND id IN (${placeholders(part.length, 2)})`,
      )
      .bind(tenantId, ...part)
      .all<{ id: string }>();
    for (const r of results) own.add(r.id);
  }
  return own;
}

/** `<photoId>/<version>` pairs of the tenant's photos that have a `photo_versions` row (missing_since rows count: they still exist). */
async function liveVersions(
  env: SweepEnv,
  tenantId: string,
  ids: string[],
): Promise<Set<string>> {
  const live = new Set<string>();
  for (const part of chunk(ids, D1_IN_CHUNK)) {
    const { results } = await forTenant(env, tenantId)
      .prepare(
        `SELECT photo_id, version FROM photo_versions WHERE tenant_id = ?1 AND photo_id IN (${placeholders(part.length, 2)})`,
      )
      .bind(tenantId, ...part)
      .all<{ photo_id: string; version: number }>();
    for (const r of results) live.add(`${r.photo_id}/${r.version}`);
  }
  return live;
}

/** True only when `tenantId` is the single tenant of the platform: then an unreferenced LEGACY key can only be its own. */
async function isOnlyTenant(env: SweepEnv, tenantId: string): Promise<boolean> {
  const { results } = await forPlatform(env)
    .prepare("SELECT id FROM tenants LIMIT 2")
    .all<{ id: string }>();
  return results.length === 1 && results[0].id === tenantId;
}

interface Candidate extends CacheKeyParts {
  key: string;
  size: number;
}

interface Verdict {
  orphans: Candidate[];
  /** Legacy keys with no photo row while other tenants exist: owner unknown, kept. */
  unattributed: number;
}

/**
 * Of the candidates (allow-listed, old enough, not pending) the ones this
 * tenant may delete. `legacy`: the keys come from the unprefixed walk (tenant
 * #1 only), where "no photo row" does not prove who owned the key.
 */
async function findOrphans(
  env: SweepEnv,
  tenantId: string,
  candidates: Candidate[],
  legacy: boolean,
): Promise<Verdict> {
  if (candidates.length === 0) return { orphans: [], unattributed: 0 };
  const own = await ownPhotoIds(env, tenantId, [
    ...new Set(candidates.map((c) => c.photoId)),
  ]);
  const gone = candidates.filter((c) => !own.has(c.photoId));
  const versionedIds = [
    ...new Set(
      candidates
        .filter((c) => own.has(c.photoId) && c.version >= 2)
        .map((c) => c.photoId),
    ),
  ];
  const versions = versionedIds.length
    ? await liveVersions(env, tenantId, versionedIds)
    : new Set<string>();
  const goneDeletable =
    !legacy || (gone.length > 0 && (await isOnlyTenant(env, tenantId)));
  const orphans = candidates.filter((c) =>
    own.has(c.photoId)
      ? c.version >= 2 && !versions.has(`${c.photoId}/${c.version}`)
      : goneDeletable,
  );
  return { orphans, unattributed: goneDeletable ? 0 : gone.length };
}

/**
 * Splits a listing into candidates, ignored keys and held ones (too young, or
 * pending). `prefix` is the tenant prefix of the phase ("" for a legacy phase):
 * a key that does not start with it is never a candidate.
 */
function sort(
  objects: Listed[],
  prefix: string,
  pending: Set<string>,
  youngAfter: number,
) {
  const candidates: Candidate[] = [];
  let ignored = 0;
  let held = 0;
  for (const o of objects) {
    const parts = o.key.startsWith(prefix)
      ? classifyCacheKey(o.key.slice(prefix.length))
      : null;
    if (!parts) {
      ignored++;
      continue;
    }
    // Missing, invalid or unparseable upload times count as young.
    const young =
      !(o.uploaded instanceof Date) || !(o.uploaded.getTime() <= youngAfter);
    if (young || pending.has(cacheEntry(parts.photoId, parts.version))) held++;
    else candidates.push({ ...parts, key: o.key, size: o.size });
  }
  return { candidates, ignored, held };
}

/** Phase 0 = the tenant's own prefix; tenant #1 then walks the legacy ones. */
const sweepPrefixes = (tenantId: string): string[] => [
  tenantPrefix(tenantId),
  ...(hasLegacyKeys(tenantId) ? LEGACY_PREFIXES : []),
];

/**
 * One page of the sweep: list, classify, look the photos up in D1 and, in
 * delete mode, delete the orphans right after (same request). Idempotent: a
 * page can be repeated and nothing outside the allow-list is ever deleted.
 */
export async function sweepPage(
  env: SweepEnv,
  tenantId: string,
  {
    mode,
    cursor,
    totals: postedTotals,
    now = new Date(),
    listLimit = SWEEP_LIST_LIMIT,
  }: SweepRequest,
): Promise<SweepPage> {
  // Fail closed before the bucket is touched.
  forTenant(env, tenantId);
  let totals = postedTotals;
  const prefixes = sweepPrefixes(tenantId);
  // A cursor saved before T7.3 is a raw R2 cursor (no `<phase>:`): restart the
  // scan from the beginning with fresh totals. Safe: the cursor never decides
  // what is deleted, and the action's chain check still gates the delete pass.
  const stale = cursor !== null && cursor !== "" && !/^\d{1,2}:/.test(cursor);
  if (stale) totals = emptySweepTotals();
  const at = parseWalkCursor(stale ? null : cursor, prefixes.length);
  const legacy = at.phase > 0;
  const listed = await env.CACHE.list({
    prefix: prefixes[at.phase],
    limit: Math.min(listLimit, SWEEP_LIST_LIMIT),
    ...(at.cursor ? { cursor: at.cursor } : {}),
  });
  const pending = new Set(
    listed.objects.length ? await readPending(env, tenantId) : [],
  );
  const { candidates, ignored, held } = sort(
    listed.objects,
    legacy ? "" : prefixes[0],
    pending,
    now.getTime() - SWEEP_MIN_AGE_MS,
  );
  const { orphans, unattributed } = await findOrphans(
    env,
    tenantId,
    candidates,
    legacy,
  );
  let deleted = 0;
  if (mode === "delete")
    for (const part of chunk(
      orphans.map((o) => o.key),
      R2_DELETE_MAX,
    )) {
      await env.CACHE.delete(part);
      deleted += part.length;
    }
  return {
    cursor: nextWalkCursor(at, prefixes.length, listed),
    totals: {
      scanned: totals.scanned + listed.objects.length,
      orphans: totals.orphans + orphans.length,
      bytes: totals.bytes + orphans.reduce((n, o) => n + o.size, 0),
      ignored: totals.ignored + ignored,
      held: totals.held + held + unattributed,
      deleted: totals.deleted + deleted,
    },
  };
}
