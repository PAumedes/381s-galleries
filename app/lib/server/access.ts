import { and, eq, isNotNull, sql } from "drizzle-orm";
import { schema } from "../../db";
import { TENANT_1_ID } from "../constants";
import {
  hasSessionCookie,
  isSecure,
  pinFingerprint,
  readGallerySession,
  readVisitorIdentity,
  safeEqual,
  type GallerySession,
} from "./auth";
import { clientUnlocked, type PinClient } from "./client-unlock";
import { hashIp } from "./crypto";
import { assertTenantId } from "./tenant";
import { forTenant } from "./tenant-db";
import { inTenant } from "./tenant-scope";
import { isExpired } from "./time";

export { isSecure };

export type AccessEnv = Pick<Env, "DB" | "SESSION_SECRET"> &
  Partial<Pick<Env, "DRIVE_MODE">>;
export type GalleryRow = typeof schema.galleries.$inferSelect;
/**
 * The album as the access gate needs it: the row plus the PIN hash of the
 * client it is assigned to (T6.52; null = unassigned or the client has no PIN).
 * Every lookup that feeds `openGallery` joins it, so the gate cannot forget it.
 */
export type AccessRow = GalleryRow & {
  clientPinHash: string | null;
  /** Times the client's PIN was set/changed/removed (null/0 = never). */
  clientPinEpoch?: number | null;
};
export type VisitorRow = typeof schema.visitors.$inferSelect;

/** Visitors created for "favourite without email" use this synthetic domain. */
export const ANON_DOMAIN = "@anon.invalid";
export const isAnon = (email: string) => email.endsWith(ANON_DOMAIN);

/** Columns that turn a `galleries` row into an `AccessRow` (use with a left join on clients). */
export const accessSelect = {
  gallery: schema.galleries,
  clientPinHash: schema.clients.pinHash,
  clientPinEpoch: schema.clients.pinEpoch,
};
export const withClientPin = <
  R extends {
    gallery: GalleryRow;
    clientPinHash: string | null;
    clientPinEpoch: number | null;
  },
>(
  r: R,
): AccessRow => ({
  ...r.gallery,
  clientPinHash: r.clientPinHash,
  clientPinEpoch: r.clientPinEpoch,
});

/** The join of an album with its client, inside one tenant (the client must be of the album's tenant too). */
export const clientOfGallery = (tenantId: string) =>
  and(
    eq(schema.galleries.clientId, schema.clients.id),
    inTenant(schema.clients, tenantId),
  );

/** The tenant's album with this slug (NOCASE), joined with its client's PIN; undefined for a slug of another tenant. */
export async function findGallery(
  env: AccessEnv,
  tenantId: string,
  slug: string,
): Promise<AccessRow | undefined> {
  const [row] = await forTenant(env, tenantId)
    .db.select(accessSelect)
    .from(schema.galleries)
    .leftJoin(schema.clients, clientOfGallery(tenantId))
    .where(
      and(
        inTenant(schema.galleries, tenantId),
        sql`${schema.galleries.slug} = ${slug} COLLATE NOCASE`,
      ),
    );
  return row && withClientPin(row);
}

/** Which PIN let a visitor in (an open album counts as "album"). */
export type PinUsed = "client" | "album";

/**
 * Fingerprint for download tokens, of the PIN that let the visitor in, so a
 * link dies when THAT PIN changes or goes and ignores the other one.
 * "client": the client's hash and PIN epoch. "album": the album's own hash, or,
 * without one, whatever the client has (so a client PIN set later voids open
 * links, and removing it does not revive them: the epoch only goes up). The
 * tenant is part of it (T7.2f) for every tenant but #1, whose value stays the
 * one minted before tenants existed.
 */
export function accessFingerprint(
  env: AccessEnv,
  tenantId: string,
  g: AccessRow,
  used: PinUsed = "album",
): Promise<string> {
  assertTenantId(tenantId);
  const epoch = g.clientPinEpoch ?? 0;
  const own = used === "album" ? g.pinHash : null;
  const clientPart =
    (g.clientPinHash ?? null) === null && epoch === 0
      ? null
      : `|client|${g.clientPinHash ?? ""}|${epoch}`;
  const base = own ?? clientPart;
  return pinFingerprint(
    tenantId === TENANT_1_ID ? base : `tenant:${tenantId}|${base ?? "-"}`,
    env,
  );
}

/** True when `pf` is the current fingerprint of either way into this album. */
export async function fingerprintCurrent(
  env: AccessEnv,
  tenantId: string,
  g: AccessRow,
  pf: string,
): Promise<boolean> {
  if (safeEqual(pf, await accessFingerprint(env, tenantId, g))) return true;
  if (!g.clientPinHash) return false;
  return safeEqual(pf, await accessFingerprint(env, tenantId, g, "client"));
}

/** True when the album asks for any PIN: its own or its client's. */
export const isPinned = (g: {
  pinHash: string | null;
  clientPinHash?: string | null;
}) => g.pinHash !== null || (g.clientPinHash ?? null) !== null;

/** Draft, archived, expired and unknown all look the same. */
export function isAvailable<G extends GalleryRow>(g: G | undefined): g is G {
  return !!g && g.status === "published" && !isExpired(g.expiresAt);
}

export function crossSite(request: Request): boolean {
  const site = request.headers.get("Sec-Fetch-Site");
  if (site && site !== "same-origin" && site !== "none") return true;
  const origin = request.headers.get("Origin");
  if (origin !== null) {
    try {
      if (new URL(origin).origin !== new URL(request.url).origin) return true;
    } catch {
      return true;
    }
  }
  return false;
}

/**
 * First 64 bits of an IPv6 address as `xxxx:xxxx:xxxx:xxxx::/64` (one subscriber
 * owns a whole /64, so per-address limits are meaningless). IPv4-mapped and
 * NAT64 addresses collapse to their embedded IPv4; IPv4 and anything
 * unparseable are returned unchanged.
 */
export function ipv6Prefix64(ip: string): string {
  if (!ip.includes(":")) return ip;
  let addr = ip.split("%")[0].toLowerCase();
  const v4 = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(addr);
  if (v4) {
    const [a, b, c, d] = v4.slice(1).map(Number);
    if ([a, b, c, d].some((n) => n > 255)) return ip;
    const hex = (x: number, y: number) => ((x << 8) | y).toString(16);
    addr = addr.slice(0, v4.index) + `${hex(a, b)}:${hex(c, d)}`;
  }
  const halves = addr.split("::");
  if (halves.length > 2) return ip;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  let groups: string[];
  if (halves.length === 2) {
    const fill = 8 - head.length - tail.length;
    if (fill < 1) return ip;
    groups = [...head, ...Array<string>(fill).fill("0"), ...tail];
  } else groups = head;
  if (groups.length !== 8 || !groups.every((g) => /^[0-9a-f]{1,4}$/.test(g)))
    return ip;
  // IPv4-mapped (::ffff:0:0/96) and NAT64 (64:ff9b::/96): key by the embedded
  // IPv4, otherwise every client behind the same gateway shares one /64.
  const n = groups.map((g) => parseInt(g, 16));
  const zeros = (from: number, to: number) =>
    n.slice(from, to).every((x) => x === 0);
  const mapped = zeros(0, 5) && n[5] === 0xffff;
  const nat64 = n[0] === 0x64 && n[1] === 0xff9b && zeros(2, 6);
  if (mapped || nat64)
    return `${n[6] >> 8}.${n[6] & 255}.${n[7] >> 8}.${n[7] & 255}`;
  return (
    groups
      .slice(0, 4)
      .map((g) => g.padStart(4, "0"))
      .join(":") + "::/64"
  );
}

/**
 * Hashed client IP. Single policy for a missing `CF-Connecting-IP`: "local" in
 * mock mode (dev), otherwise null (callers decide: 429 or no dedupe bucket).
 * `prefix64` collapses IPv6 addresses to their /64 (abuse limiters).
 */
export async function clientIpHash(
  request: Request,
  env: AccessEnv,
  opts: { prefix64?: boolean } = {},
): Promise<string | null> {
  const ip =
    request.headers.get("CF-Connecting-IP") ??
    (env.DRIVE_MODE === "mock" ? "local" : null);
  if (!ip) return null;
  return hashIp(
    opts.prefix64 ? ipv6Prefix64(ip.trim()) : ip,
    env.SESSION_SECRET,
  );
}

/** True when the album's client has a PIN and this request has entered it. */
async function enteredClientPin(
  request: Request,
  gallery: AccessRow,
  env: AccessEnv,
  tenantId: string,
): Promise<boolean> {
  if (!gallery.clientId || !gallery.clientPinHash) return false;
  return clientUnlocked(
    request,
    { id: gallery.clientId, pinHash: gallery.clientPinHash },
    env,
    tenantId,
  );
}

/** An "unlocked" session of an album without own PIN proves nothing. */
const enteredOwnPin = (
  gallery: AccessRow,
  session: GallerySession | null,
): boolean => gallery.pinHash !== null && !!session?.unlocked;

/**
 * The gate every client route shares: the gallery is available and, when any
 * PIN protects it, this request entered the client PIN (opens every album of
 * the client) or this album's own PIN (opens only this album). Otherwise null.
 * A row of another tenant than the request's is never open, whatever the
 * cookies say.
 */
export async function openGallery(
  request: Request,
  gallery: AccessRow | undefined,
  env: AccessEnv,
  tenantId: string,
): Promise<{
  g: AccessRow;
  session: GallerySession | null;
  used: PinUsed;
} | null> {
  if (!isAvailable(gallery) || gallery.tenantId !== tenantId) return null;
  const byClient = await enteredClientPin(request, gallery, env, tenantId);
  const session = await readGallerySession(
    request,
    { id: gallery.id, pinHash: gallery.pinHash },
    env,
    tenantId,
  );
  const byAlbum = enteredOwnPin(gallery, session);
  if (isPinned(gallery) && !byClient && !byAlbum) return null;
  // With both PINs held, links stay bound to the album's own.
  if (byAlbum || !byClient) return { g: gallery, session, used: "album" };
  return {
    g: gallery,
    session:
      session ??
      (await readVisitorIdentity(request, gallery.id, env, tenantId)),
    used: "client",
  };
}

/**
 * For what belongs to a PIN client rather than to one album (its logo): true
 * when this request entered the client PIN, or can open one of the client's
 * albums by that album's own PIN.
 */
export async function unlockedForClient(
  request: Request,
  client: PinClient,
  env: AccessEnv,
  tenantId: string,
): Promise<boolean> {
  if (await clientUnlocked(request, client, env, tenantId)) return true;
  if (!hasSessionCookie(request)) return false;
  const rows = await forTenant(env, tenantId)
    .db.select(accessSelect)
    .from(schema.galleries)
    .leftJoin(schema.clients, clientOfGallery(tenantId))
    .where(
      and(
        inTenant(schema.galleries, tenantId),
        eq(schema.galleries.clientId, client.id),
        isNotNull(schema.galleries.pinHash),
      ),
    );
  // Not `openGallery`: it would verify the client cookies again for each album,
  // so forged ones would multiply the signature checks.
  for (const row of rows) {
    const g = withClientPin(row);
    if (
      isAvailable(g) &&
      enteredOwnPin(g, await readGallerySession(request, g, env, tenantId))
    )
      return true;
  }
  return false;
}

/**
 * Visitor gate (favourites now, downloads in Phase 3): when the gallery
 * requires an email, a missing or anonymous visitor gets `email_required`.
 */
export async function requireVisitor(
  env: AccessEnv,
  tenantId: string,
  g: GalleryRow,
  session: GallerySession | null,
): Promise<{ visitor: VisitorRow | null; error?: "email_required" }> {
  let visitor: VisitorRow | null = null;
  if (session?.visitorId) {
    const [v] = await forTenant(env, tenantId)
      .db.select()
      .from(schema.visitors)
      .where(
        and(
          inTenant(schema.visitors, tenantId),
          eq(schema.visitors.id, session.visitorId),
          eq(schema.visitors.galleryId, g.id),
        ),
      );
    visitor = v ?? null;
  }
  if (g.requireEmail && (!visitor || isAnon(visitor.email))) {
    return { visitor, error: "email_required" };
  }
  return { visitor };
}
