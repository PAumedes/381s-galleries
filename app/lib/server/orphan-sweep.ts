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
 *    (the studio logo, anything unknown or oddly shaped) is only counted as
 *    ignored and never touched.
 *  - A key is an orphan only when its photo has no `photos` row, or it is a
 *    v>=2 key and the photo has no `photo_versions` row for that version.
 *    Rows in grace (`missing_since`) still exist, so they protect their keys.
 *  - Entries still in `r2_pending_deletes` belong to the sync that queued them,
 *    and objects younger than SWEEP_MIN_AGE_MS may belong to a photo being
 *    added (a `/img` fill): both are "held", never deleted.
 *  - The delete pass trusts nothing from the scan: it lists again and, in the
 *    SAME request, re-reads D1 right before deleting (a photo created after the
 *    scan survives).
 *  - TENANTS (T7.2i): R2 keys are still `<photoId>/<variant>` (global uuids;
 *    the per-tenant prefix is T7.3), so a key whose photo row is gone cannot be
 *    attributed to a tenant. A sweep for tenant A therefore treats a photo of
 *    ANY tenant as live (the photo lookup is global), counts keys of other
 *    tenants' photos as ignored (never touched, never an orphan), and deletes
 *    only (1) the v>=2 keys of A's own photos that lack a version row, and
 *    (2) keys with no photo row anywhere, and only while A is the ONLY tenant
 *    of the platform. With two or more tenants those unattributable keys are
 *    "held". A failed or blank tenant fails closed (throws before any delete).
 *  - Only R2 cache keys are deleted (exact keys, in calls of <= 1000). Drive is
 *    never touched and no D1 row is written here.
 * Budget per request: one R2 list call (<= 1000 keys) + at most
 * SWEEP_WORST_CASE_D1_QUERIES D1 queries + one R2 delete call per 1000 orphans,
 * all inside the Workers Free limits; the caller continues with the cursor.
 * `tenants` is read once, only when a key has no photo row in any tenant.
 */
import { IMAGE_VARIANTS } from "../constants";
import type { ImageVariant } from "../constants";
import {
  D1_FREE_QUERIES_PER_INVOCATION,
  D1_IN_CHUNK,
  INVOCATION_SAFETY,
} from "./d1-limits";
import { readPending } from "./gallery-delete";
import { cacheEntry } from "./image-source";
import { R2_DELETE_MAX } from "./sync-state";
import { chunk } from "./sync-helpers";
import { forPlatform, forTenant } from "./tenant-db";

/** Keys per R2 list call (the R2 maximum). */
export const SWEEP_LIST_LIMIT = 1000;
/** Objects younger than this are never orphans (a `/img` fill or warm of a photo being added). */
export const SWEEP_MIN_AGE_MS = 60 * 60_000;
/** A delete pass needs a scan that finished within this long (the owner saw its totals). */
export const SWEEP_SCAN_VALID_MS = 24 * 60 * 60_000;
/** Longest cursor accepted from a form (R2 cursors are short opaque strings). */
export const SWEEP_CURSOR_MAX = 1024;
/** pending-deletes read + tenant count + (photo lookups + version lookups) for the largest page, one id per key. */
export const SWEEP_WORST_CASE_D1_QUERIES =
  2 + 2 * Math.ceil(SWEEP_LIST_LIMIT / D1_IN_CHUNK);
if (
  SWEEP_WORST_CASE_D1_QUERIES >
  D1_FREE_QUERIES_PER_INVOCATION - INVOCATION_SAFETY
)
  throw new Error("orphan sweep page exceeds the D1 query budget");

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const VERSION = "v([2-9]|[1-9][0-9]{1,2})"; // 2..999, canonical digits
const KEY_RE = new RegExp(
  `^(${UUID})(?:/${VERSION})?/(${IMAGE_VARIANTS.join("|")})$`,
);

export interface CacheKeyParts {
  photoId: string;
  version: number;
  variant: ImageVariant;
}

/** The strict allow-list: what `cacheKey()` writes, nothing else (null = not ours, never touch). */
export function classifyCacheKey(key: string): CacheKeyParts | null {
  const m = KEY_RE.exec(key);
  if (!m) return null;
  return {
    photoId: m[1],
    version: m[2] ? Number(m[2]) : 1,
    variant: m[3] as ImageVariant,
  };
}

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
export function parseSweepTotals(raw: unknown): SweepTotals {
  let v: unknown = null;
  try {
    v = typeof raw === "string" ? JSON.parse(raw) : null;
  } catch {
    /* start from zero */
  }
  const out = emptySweepTotals();
  if (typeof v !== "object" || v === null) return out;
  for (const k of Object.keys(out) as (keyof SweepTotals)[]) {
    const n = (v as Record<string, unknown>)[k];
    if (typeof n === "number" && Number.isSafeInteger(n) && n >= 0) out[k] = n;
  }
  return out;
}

/** Cursor posted back by a form: null = start; undefined = not acceptable. */
export function parseSweepCursor(raw: unknown): string | null | undefined {
  if (raw === null || raw === undefined || raw === "") return null;
  if (typeof raw !== "string" || raw.length > SWEEP_CURSOR_MAX)
    return undefined;
  // eslint-disable-next-line no-control-regex
  return /[\u0000-\u001f]/.test(raw) ? undefined : raw;
}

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

/**
 * Owner tenant of each photo id that has a `photos` row, in chunks under the
 * bound-parameter limit. DELIBERATELY not tenant-filtered: a photo of another
 * tenant is live, and filtering would make it look like an orphan.
 */
async function photoOwners(
  env: SweepEnv,
  ids: string[],
): Promise<Map<string, string>> {
  const owners = new Map<string, string>();
  for (const part of chunk(ids, D1_IN_CHUNK)) {
    const { results } = await forPlatform(env, { crossTenantRead: ["photos"] })
      .prepare(
        `SELECT id, tenant_id FROM photos WHERE id IN (${part.map((_, i) => `?${i + 1}`).join(",")})`,
      )
      .bind(...part)
      .all<{ id: string; tenant_id: string }>();
    for (const r of results) owners.set(r.id, r.tenant_id);
  }
  return owners;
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
        `SELECT photo_id, version FROM photo_versions WHERE tenant_id = ?1 AND photo_id IN (${part.map((_, i) => `?${i + 2}`).join(",")})`,
      )
      .bind(tenantId, ...part)
      .all<{ photo_id: string; version: number }>();
    for (const r of results) live.add(`${r.photo_id}/${r.version}`);
  }
  return live;
}

/** True only when `tenantId` is the single tenant of the platform: then an unreferenced key can only be its own. */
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
  /** Keys of another tenant's photos: not this sweep's business. */
  foreign: number;
  /** Keys with no photo row in any tenant while others exist: owner unknown. */
  unattributed: number;
}

/** Of the candidates (allow-listed, old enough, not pending) the ones this tenant may delete: its orphans. */
async function findOrphans(
  env: SweepEnv,
  tenantId: string,
  candidates: Candidate[],
): Promise<Verdict> {
  if (candidates.length === 0)
    return { orphans: [], foreign: 0, unattributed: 0 };
  const owners = await photoOwners(env, [
    ...new Set(candidates.map((c) => c.photoId)),
  ]);
  const own = candidates.filter((c) => owners.get(c.photoId) === tenantId);
  const gone = candidates.filter((c) => !owners.has(c.photoId));
  const versionedIds = [
    ...new Set(own.filter((c) => c.version >= 2).map((c) => c.photoId)),
  ];
  const versions = versionedIds.length
    ? await liveVersions(env, tenantId, versionedIds)
    : new Set<string>();
  const deletableGone = gone.length && (await isOnlyTenant(env, tenantId));
  const orphans = candidates.filter((c) =>
    owners.has(c.photoId)
      ? owners.get(c.photoId) === tenantId &&
        c.version >= 2 &&
        !versions.has(`${c.photoId}/${c.version}`)
      : deletableGone,
  );
  return {
    orphans,
    foreign: candidates.length - own.length - gone.length,
    unattributed: deletableGone ? 0 : gone.length,
  };
}

/** Splits a listing into candidates, ignored keys and held ones (too young, or pending). */
function sort(objects: Listed[], pending: Set<string>, youngAfter: number) {
  const candidates: Candidate[] = [];
  let ignored = 0;
  let held = 0;
  for (const o of objects) {
    const parts = classifyCacheKey(o.key);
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
    totals,
    now = new Date(),
    listLimit = SWEEP_LIST_LIMIT,
  }: SweepRequest,
): Promise<SweepPage> {
  // Fail closed before the bucket is touched.
  forTenant(env, tenantId);
  const listed = await env.CACHE.list({
    limit: Math.min(listLimit, SWEEP_LIST_LIMIT),
    ...(cursor ? { cursor } : {}),
  });
  const pending = new Set(
    listed.objects.length ? await readPending(env, tenantId) : [],
  );
  const { candidates, ignored, held } = sort(
    listed.objects,
    pending,
    now.getTime() - SWEEP_MIN_AGE_MS,
  );
  const { orphans, foreign, unattributed } = await findOrphans(
    env,
    tenantId,
    candidates,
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
  const next = listed.truncated ? (listed.cursor ?? null) : null;
  // An incomplete listing must never read as "the whole bucket was walked",
  // and a cursor that does not advance would loop forever.
  if (listed.truncated && (!next || next === cursor))
    throw new Error("orphan sweep: listing did not advance");
  return {
    cursor: next,
    totals: {
      scanned: totals.scanned + listed.objects.length,
      orphans: totals.orphans + orphans.length,
      bytes: totals.bytes + orphans.reduce((n, o) => n + o.size, 0),
      ignored: totals.ignored + ignored + foreign,
      held: totals.held + held + unattributed,
      deleted: totals.deleted + deleted,
    },
  };
}
