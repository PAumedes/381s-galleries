/**
 * Tenant #1's legacy R2 keys (T7.3): production wrote `<id>/<variant>` and
 * `brand/...` before keys carried the tenant. Two admin steps (setup page,
 * "Mantenimiento"), each one bounded page per request, idempotent and for
 * tenant #1 ONLY (any other tenant throws before an R2 call):
 *
 *  1. `copyLegacyPage`: copies each legacy object that tenant #1 still uses
 *     (a photo row, or its `photo_versions` row for v>=2; the current studio or
 *     client logo version) to `t/<#1>/<same name>` with get + put, keeping the
 *     content type and the custom metadata. A new key that already exists is
 *     never overwritten ("skipped"); the legacy key is never deleted here.
 *  2. `deleteLegacyPage`: deletes a legacy key ONLY when the new key exists
 *     with the very same size (`head`); anything else is kept, any error keeps
 *     the key (fail closed).
 *
 * The listing walks sixteen legacy prefixes (`0`..`f`: a photo id starts with a
 * hex digit and `brand/` starts with `b`), never the whole bucket, so it never
 * names another tenant's `t/...` keys. Budget per request: 1 list + at most
 * 3 R2 calls per copied key (COPY_PAGE_KEYS = 10) + <= 4 D1 queries, or 1 list +
 * 1 head per key + 1 delete (DELETE_PAGE_KEYS = 30): under the 50 subrequests
 * of Workers Free, with the route's own queries on top.
 */
import { classifyObjectName, hasLegacyKeys, tenantKey } from "./r2-keys";
import type { ObjectName } from "./r2-keys";
import { nextWalkCursor, parseCounters, parseWalkCursor } from "./r2-walk";
import { getTenantSettings, SETTINGS_KEYS } from "./settings";
import { placeholders } from "./sync-helpers";
import { forTenant } from "./tenant-db";
import type { TenantDb } from "./tenant-db";

export const COPY_PAGE_KEYS = 10;
export const DELETE_PAGE_KEYS = 30;
/** A photo id starts with a hex digit and `brand/` with `b`: sixteen prefixes cover every legacy key. */
export const LEGACY_PREFIXES: readonly string[] = [..."0123456789abcdef"];

export interface LegacyTotals {
  /** Legacy keys listed so far. */
  scanned: number;
  copied: number;
  /** Copy: the new key already existed (or the old one vanished). */
  skipped: number;
  /** Errors; the key stays as it was and a rerun retries it. These are the keys still left to copy / delete. */
  failed: number;
  /** Not one of ours, or no longer used by tenant #1 (never copied). */
  ignored: number;
  /** Delete: legacy keys kept because no copy of the same size exists. */
  kept: number;
  deleted: number;
}

export const emptyLegacyTotals = (): LegacyTotals => ({
  scanned: 0,
  copied: 0,
  skipped: 0,
  failed: 0,
  ignored: 0,
  kept: 0,
  deleted: 0,
});

export const parseLegacyTotals = (raw: unknown): LegacyTotals =>
  parseCounters(raw, emptyLegacyTotals());

export interface LegacyStep {
  cursor: string | null;
  totals: LegacyTotals;
}
type LegacyEnv = Pick<Env, "DB" | "CACHE">;

function assertLegacyTenant(tenantId: string): void {
  if (!hasLegacyKeys(tenantId))
    throw new Error("legacy R2 keys exist for tenant #1 only");
}

type Named = { key: string; name: ObjectName };
type NamedOf<K extends ObjectName["kind"]> = {
  key: string;
  name: Extract<ObjectName, { kind: K }>;
};
const ofKind = <K extends ObjectName["kind"]>(
  names: Named[],
  kind: K,
): NamedOf<K>[] => names.filter((n): n is NamedOf<K> => n.name.kind === kind);

/** Photo keys with a `photos` row of the tenant (and, for v>=2, a `photo_versions` row). */
async function usedPhotos(
  tdb: TenantDb,
  tenantId: string,
  photos: NamedOf<"photo">[],
): Promise<string[]> {
  if (!photos.length) return [];
  const ids = [...new Set(photos.map((n) => n.name.photoId))];
  const rows = await tdb
    .prepare(
      `SELECT id FROM photos WHERE tenant_id = ?1 AND id IN (${placeholders(ids.length, 2)})`,
    )
    .bind(tenantId, ...ids)
    .all<{ id: string }>();
  const have = new Set(rows.results.map((r) => r.id));
  const versioned = [
    ...new Set(
      photos.filter((n) => n.name.version >= 2).map((n) => n.name.photoId),
    ),
  ];
  const versions = new Set<string>();
  if (versioned.length) {
    const vrows = await tdb
      .prepare(
        `SELECT photo_id, version FROM photo_versions WHERE tenant_id = ?1 AND photo_id IN (${placeholders(versioned.length, 2)})`,
      )
      .bind(tenantId, ...versioned)
      .all<{ photo_id: string; version: number }>();
    for (const r of vrows.results) versions.add(`${r.photo_id}/${r.version}`);
  }
  return photos
    .filter(
      (n) =>
        have.has(n.name.photoId) &&
        (n.name.version < 2 ||
          versions.has(`${n.name.photoId}/${n.name.version}`)),
    )
    .map((n) => n.key);
}

/** Studio-logo keys naming the version the tenant's pointer holds now. */
async function usedStudioLogos(
  env: LegacyEnv,
  tenantId: string,
  logos: NamedOf<"studio-logo">[],
): Promise<string[]> {
  if (!logos.length) return [];
  const rows = await getTenantSettings(env, tenantId, [
    SETTINGS_KEYS.logoOnLight,
    SETTINGS_KEYS.logoOnDark,
  ]);
  const current = {
    "on-light": versionOf(rows.get(SETTINGS_KEYS.logoOnLight)),
    "on-dark": versionOf(rows.get(SETTINGS_KEYS.logoOnDark)),
  };
  return logos
    .filter((n) => current[n.name.variant] === n.name.v)
    .map((n) => n.key);
}

/** Client-logo keys naming the `logo_v` of a client of the tenant. */
async function usedClientLogos(
  tdb: TenantDb,
  tenantId: string,
  logos: NamedOf<"client-logo">[],
): Promise<string[]> {
  if (!logos.length) return [];
  const ids = [...new Set(logos.map((n) => n.name.clientId))];
  const rows = await tdb
    .prepare(
      `SELECT id, logo_v FROM clients WHERE tenant_id = ?1 AND id IN (${placeholders(ids.length, 2)})`,
    )
    .bind(tenantId, ...ids)
    .all<{ id: string; logo_v: string | null }>();
  const current = new Map(rows.results.map((r) => [r.id, r.logo_v]));
  return logos
    .filter((n) => current.get(n.name.clientId) === n.name.v)
    .map((n) => n.key);
}

/** Which of these legacy names tenant #1 still uses (a row points at them). */
async function usedNames(
  env: LegacyEnv,
  tenantId: string,
  names: Named[],
): Promise<Set<string>> {
  const tdb = forTenant(env, tenantId);
  return new Set([
    ...(await usedPhotos(tdb, tenantId, ofKind(names, "photo"))),
    ...(await usedStudioLogos(env, tenantId, ofKind(names, "studio-logo"))),
    ...(await usedClientLogos(tdb, tenantId, ofKind(names, "client-logo"))),
  ]);
}

/** The `v` of a studio-logo settings value (`{"t": type, "v": version}`), or null. */
function versionOf(raw: string | undefined): string | null {
  try {
    const v = (JSON.parse(raw ?? "null") as { v?: unknown } | null)?.v;
    return typeof v === "string" ? v : null;
  } catch {
    return null;
  }
}

type CopyOutcome = "copied" | "skipped" | "failed";

/** get + put of one legacy object to its new key; never deletes, never overwrites. */
async function copyOne(
  bucket: R2Bucket,
  tenantId: string,
  key: string,
): Promise<CopyOutcome> {
  try {
    const dest = tenantKey(tenantId, key);
    if (await bucket.head(dest)) return "skipped";
    const source = await bucket.get(key);
    if (!source) return "skipped"; // removed meanwhile (cleanup, sweep)
    await bucket.put(dest, source.body, {
      httpMetadata: source.httpMetadata,
      customMetadata: source.customMetadata,
    });
    return "copied";
  } catch (err) {
    console.error("r2 copy failed", err instanceof Error ? err.name : "error");
    return "failed";
  }
}

/** One bounded page of the copy step. Throws (nothing copied) on a bad cursor, another tenant or a failing list / D1 read. */
export async function copyLegacyPage(
  env: LegacyEnv,
  tenantId: string,
  { cursor, totals }: LegacyStep,
): Promise<LegacyStep> {
  assertLegacyTenant(tenantId);
  const at = parseWalkCursor(cursor, LEGACY_PREFIXES.length);
  const listed = await env.CACHE.list({
    prefix: LEGACY_PREFIXES[at.phase],
    limit: COPY_PAGE_KEYS,
    ...(at.cursor ? { cursor: at.cursor } : {}),
  });
  const known = listed.objects.flatMap((o) => {
    const name = classifyObjectName(o.key);
    return name ? [{ key: o.key, name }] : [];
  });
  const used = known.length
    ? await usedNames(env, tenantId, known)
    : new Set<string>();
  const out = { copied: 0, skipped: 0, failed: 0 };
  for (const n of known)
    if (used.has(n.key)) out[await copyOne(env.CACHE, tenantId, n.key)]++;
  return {
    cursor: nextWalkCursor(at, LEGACY_PREFIXES.length, listed),
    totals: {
      ...totals,
      scanned: totals.scanned + listed.objects.length,
      copied: totals.copied + out.copied,
      skipped: totals.skipped + out.skipped,
      failed: totals.failed + out.failed,
      ignored: totals.ignored + listed.objects.length - used.size,
    },
  };
}

/** One bounded page of the delete step: only keys whose copy exists with the same size go. */
export async function deleteLegacyPage(
  env: Pick<Env, "CACHE">,
  tenantId: string,
  { cursor, totals }: LegacyStep,
): Promise<LegacyStep> {
  assertLegacyTenant(tenantId);
  const at = parseWalkCursor(cursor, LEGACY_PREFIXES.length);
  const listed = await env.CACHE.list({
    prefix: LEGACY_PREFIXES[at.phase],
    limit: DELETE_PAGE_KEYS,
    ...(at.cursor ? { cursor: at.cursor } : {}),
  });
  let ignored = 0;
  let kept = 0;
  let failed = 0;
  const verified: string[] = [];
  for (const o of listed.objects) {
    if (!classifyObjectName(o.key)) {
      ignored++;
      continue;
    }
    try {
      const copy = await env.CACHE.head(tenantKey(tenantId, o.key));
      if (copy && typeof o.size === "number" && copy.size === o.size)
        verified.push(o.key);
      else kept++;
    } catch {
      failed++;
    }
  }
  let deleted = 0;
  if (verified.length)
    try {
      await env.CACHE.delete(verified);
      deleted = verified.length;
    } catch (err) {
      console.error(
        "r2 legacy delete failed",
        err instanceof Error ? err.name : "error",
      );
      failed += verified.length;
    }
  return {
    cursor: nextWalkCursor(at, LEGACY_PREFIXES.length, listed),
    totals: {
      ...totals,
      scanned: totals.scanned + listed.objects.length,
      ignored: totals.ignored + ignored,
      kept: totals.kept + kept,
      failed: totals.failed + failed,
      deleted: totals.deleted + deleted,
    },
  };
}
