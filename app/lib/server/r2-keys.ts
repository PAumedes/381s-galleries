import { IMAGE_VARIANTS, TENANT_1_ID } from "../constants";
import type { ImageVariant } from "../constants";
import { cacheEntry } from "./image-source";
import { assertTenantId } from "./tenant";

/**
 * Every R2 key of a tenant lives under `t/<tenantId>/` (T7.3): photo variants
 * (`<id>[/v<N>]/<variant>`), the studio logo and the client logos
 * (`brand/...`). This is the ONLY place a key is built from a tenant id, so a
 * request on tenant B's host cannot name a key outside B's prefix.
 *
 * LEGACY keys (the same names without the prefix) exist for tenant #1 only: they
 * are what production wrote before T7.3. They are READ (after the new key, until
 * the owner has run the copy and delete-legacy steps of the setup page) and
 * DELETED together with the new ones, but never WRITTEN. A tenant other than
 * #1 never reads or deletes a legacy key.
 */

/** R2 `delete(keys[])` takes at most this many keys per call. */
export const R2_DELETE_MAX = 1000;

const TENANT_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A tenant id as the app mints it: a lowercase uuid, nothing else. */
export const isTenantId = (value: unknown): value is string =>
  typeof value === "string" && TENANT_ID.test(value);

/** `t/<tenantId>/`, or throws for anything that is not a lowercase uuid (no `..`, no slash, no blank). */
export function tenantPrefix(tenantId: unknown): string {
  assertTenantId(tenantId);
  if (!isTenantId(tenantId)) throw new Error("invalid tenant id");
  return `t/${tenantId}/`;
}

/** Only tenant #1 has legacy (unprefixed) keys. Throws for a malformed tenant id. */
export function hasLegacyKeys(tenantId: unknown): boolean {
  tenantPrefix(tenantId);
  return tenantId === TENANT_1_ID;
}

/**
 * A legacy-form name (`<id>/<variant>`, `brand/...`) is safe to join to a
 * prefix: not empty, not absolute, no `.` / `..` / empty segment, and not
 * itself a tenant-prefixed key.
 */
function assertName(name: string): void {
  const ok =
    name.length > 0 &&
    !name.startsWith("t/") &&
    name.split("/").every((s) => s !== "" && s !== "." && s !== "..");
  if (!ok) throw new Error("invalid r2 name");
}

/** The key a write goes to: `t/<tenantId>/<name>`. */
export function tenantKey(tenantId: unknown, name: string): string {
  const prefix = tenantPrefix(tenantId);
  assertName(name);
  return prefix + name;
}

/** The keys a read tries, in order: the new key, then the legacy one for tenant #1 only. */
export function readKeys(tenantId: unknown, name: string): string[] {
  const key = tenantKey(tenantId, name);
  return hasLegacyKeys(tenantId) ? [key, name] : [key];
}

type PhotoRef = { id: string; version?: number };
const photoName = (photo: PhotoRef, variant: ImageVariant) =>
  `${cacheEntry(photo.id, photo.version ?? 1)}/${variant}`;

/** R2 key of one variant of a photo (`t/<tenant>/<id>[/v<N>]/<variant>`). */
export const photoKey = (
  tenantId: unknown,
  photo: PhotoRef,
  variant: ImageVariant,
) => tenantKey(tenantId, photoName(photo, variant));

/** The keys a read of that variant tries (new, then legacy for tenant #1). */
export const photoReadKeys = (
  tenantId: unknown,
  photo: PhotoRef,
  variant: ImageVariant,
) => readKeys(tenantId, photoName(photo, variant));

/**
 * Every key of one cache entry (`<id>` or `<id>/v<N>`): each variant under the
 * prefix, plus the legacy ones for tenant #1. What a delete names.
 */
export function entryKeys(tenantId: unknown, entry: string): string[] {
  return IMAGE_VARIANTS.flatMap((variant) =>
    readKeys(tenantId, `${entry}/${variant}`),
  );
}

/** Entries one `delete(keys[])` call can carry for this tenant (never more than 1000 keys). */
export function entriesPerDeleteCall(tenantId: unknown): number {
  const keysPerEntry = hasLegacyKeys(tenantId)
    ? IMAGE_VARIANTS.length * 2
    : IMAGE_VARIANTS.length;
  return Math.floor(R2_DELETE_MAX / keysPerEntry);
}

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const VERSION = "v([2-9]|[1-9][0-9]{1,2})"; // 2..999, canonical digits
const PHOTO_NAME_RE = new RegExp(
  `^(${UUID})(?:/${VERSION})?/(${IMAGE_VARIANTS.join("|")})$`,
);
const STUDIO_LOGO_NAME_RE = /^brand\/logo-on-(light|dark)-([0-9a-f]{16})$/;
const CLIENT_LOGO_NAME_RE = new RegExp(
  `^brand/client-logo-(${UUID})-([0-9a-f]{16})$`,
);

export interface CacheKeyParts {
  photoId: string;
  version: number;
  variant: ImageVariant;
}

/** The strict allow-list for photo objects: what `photoKey()` writes, minus the prefix (null = not ours, never touch). */
export function classifyCacheKey(name: string): CacheKeyParts | null {
  const m = PHOTO_NAME_RE.exec(name);
  if (!m) return null;
  return {
    photoId: m[1],
    version: m[2] ? Number(m[2]) : 1,
    variant: m[3] as ImageVariant,
  };
}

/** Every object name the app ever wrote (legacy form, without the tenant prefix). */
export type ObjectName =
  | ({ kind: "photo" } & CacheKeyParts)
  | { kind: "studio-logo"; variant: "on-light" | "on-dark"; v: string }
  | { kind: "client-logo"; clientId: string; v: string };

/** Classifies a legacy-form name; null = not one of ours (never copied, never deleted). */
export function classifyObjectName(name: string): ObjectName | null {
  const photo = classifyCacheKey(name);
  if (photo) return { kind: "photo", ...photo };
  const studio = STUDIO_LOGO_NAME_RE.exec(name);
  if (studio)
    return {
      kind: "studio-logo",
      variant: `on-${studio[1]}` as "on-light" | "on-dark",
      v: studio[2],
    };
  const client = CLIENT_LOGO_NAME_RE.exec(name);
  return client
    ? { kind: "client-logo", clientId: client[1], v: client[2] }
    : null;
}

/**
 * The first object among `keys` (in order) that `accept` takes; a rejected
 * object's body is cancelled. Used for the dual read: the tenant's key, then
 * the legacy one.
 */
export async function readFirst(
  bucket: Pick<R2Bucket, "get">,
  keys: string[],
  accept: (found: R2ObjectBody) => boolean = () => true,
): Promise<R2ObjectBody | null> {
  for (const key of keys) {
    const found = await bucket.get(key);
    if (!found) continue;
    if (accept(found)) return found;
    await found.body.cancel();
  }
  return null;
}
