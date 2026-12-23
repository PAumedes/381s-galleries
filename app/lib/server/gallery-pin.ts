/** PIN unlock of a locked gallery (POST), with its two rate limits. */
import { asLang } from "../../i18n/lang";
import { galleryPath } from "../gallery-path";
import { PIN_MAX_ATTEMPTS } from "../pin-rules";
import {
  clientIpHash,
  crossSite,
  isAvailable,
  isPinned,
  isSecure,
  openGallery,
} from "./access";
import type { AccessEnv, AccessRow } from "./access";
import { updateSession } from "./auth";
import { clientUnlockCookie } from "./client-unlock";
import { verifyPin } from "./crypto";
import { findGalleryWithClient, sameClient } from "./gallery-resolve";
import {
  hit,
  refundRateLimit,
  resetRateLimit,
  type RateRule,
} from "./rate-limit";

type GalleryEnv = AccessEnv;

const UNKNOWN_GALLERY = "unknown";
export { PIN_MAX_ATTEMPTS };
export const PIN_WINDOW_MS = 10 * 60 * 1000;
/** Per gallery, across all IPs (a 4-digit PIN is otherwise guessable by rotating IPs). */
export const PIN_GALLERY_MAX_ATTEMPTS = 100;
/** Wrong-PIN guesses per IP+gallery. */
const PIN_RATE: RateRule = {
  scope: "pin",
  max: PIN_MAX_ATTEMPTS,
  windowMs: PIN_WINDOW_MS,
};
/** Wrong-PIN guesses per gallery, all IPs. */
const PIN_GALLERY_RATE: RateRule = {
  scope: "pinG",
  max: PIN_GALLERY_MAX_ATTEMPTS,
  windowMs: PIN_WINDOW_MS,
};

// Valid-format hash of nothing: stands in for a PIN that does not exist.
const DUMMY_HASH = `pbkdf2$100000$${"A".repeat(22)}$${"A".repeat(43)}`;

export type UnlockResult =
  | { status: 303; location: string; setCookie: string }
  | { status: 303; location: string; setCookie?: undefined }
  | { status: 400; attempt: number }
  | { status: 403; attempt: number }
  | { status: 404 | 429; attempt: number };

/**
 * What the gate form posted: the PIN and the cosmetic attempt counter (a plain
 * count of at most 4 digits, else 0; the rate limit, not this, stops guessing).
 */
async function readGateForm(
  request: Request,
): Promise<{ pin: string; attempt: number }> {
  let pin = "";
  let attempt = 0;
  try {
    const form = await request.formData();
    const v = form.get("pin");
    if (typeof v === "string") pin = v.slice(0, 256);
    const a = form.get("attempt");
    if (typeof a === "string" && /^\d{1,4}$/.test(a)) attempt = Number(a);
  } catch {
    /* treated as empty */
  }
  return { pin, attempt };
}

/**
 * Which PINs `pin` matches. One PBKDF2 per PIN that exists, and one against a
 * dummy when none does (unknown album): Workers Free has 10 ms of CPU, so a
 * missing PIN is never paid for (PLAN §6).
 */
async function matchPins(
  pin: string,
  clientHash: string | null,
  ownHash: string | null,
): Promise<{ client: boolean; own: boolean }> {
  const check = async (hash: string | null) =>
    hash !== null && (await verifyPin(pin, hash)) && !!pin;
  if (clientHash === null && ownHash === null) {
    await verifyPin(pin, DUMMY_HASH);
    return { client: false, own: false };
  }
  const [client, own] = await Promise.all([check(clientHash), check(ownHash)]);
  return { client, own };
}

/**
 * The two budgets every entry on a protected album counts against: the
 * album's and the client's (so rotating albums never adds client PIN guesses).
 * Without a client PIN the second is a stand-in, the same D1 work.
 */
const budgetsOf = (g: AccessRow) => ({
  album: g.id,
  client: g.clientPinHash ? g.clientId! : `none:${g.id}`,
});
type Budgets = ReturnType<typeof budgetsOf>;

/** Counts one guess in both budgets; false when either is used up. */
async function takeGuess(
  env: GalleryEnv,
  tenantId: string,
  ipHash: string,
  b: Budgets,
): Promise<boolean> {
  // Per visitor first: a blocked one never spends the gallery-wide budget.
  for (const id of [b.album, b.client])
    if (!(await hit(env, tenantId, PIN_RATE, `${ipHash}:${id}`))) return false;
  for (const id of [b.album, b.client])
    if (!(await hit(env, tenantId, PIN_GALLERY_RATE, id))) return false;
  return true;
}

/**
 * After a correct PIN. Only wrong guesses consume a gallery-wide budget, so
 * both get this hit back (never a reset, which would hand guessers a fresh
 * budget). The visitor's own counters are cleared, except the client's when
 * only the album PIN was proven: knowing it must not refill client PIN guesses.
 */
async function returnGuess(
  env: GalleryEnv,
  tenantId: string,
  ipHash: string,
  b: Budgets,
  keepClientCount: boolean,
): Promise<void> {
  for (const id of [b.album, b.client]) {
    const key = `${ipHash}:${id}`;
    if (keepClientCount && id === b.client)
      await refundRateLimit(env, tenantId, PIN_RATE, key);
    else await resetRateLimit(env, tenantId, PIN_RATE, key);
    await refundRateLimit(env, tenantId, PIN_GALLERY_RATE, id);
  }
}

/** An unknown (or unavailable) album: throttled and timed like a real one, then 404. */
async function refuseUnknown(
  env: GalleryEnv,
  tenantId: string,
  ipHash: string | null,
  pin: string,
  attempt: number,
): Promise<UnlockResult> {
  if (
    !ipHash ||
    !(await hit(env, tenantId, PIN_RATE, `${ipHash}:${UNKNOWN_GALLERY}`))
  )
    return { status: 429, attempt };
  await matchPins(pin, null, null);
  return { status: 404, attempt };
}

/**
 * The cookie of the PIN that matched: the client's (which wins when both do,
 * being the wider one) or this album's unlocked session.
 */
function sessionFor(
  request: Request,
  env: GalleryEnv,
  tenantId: string,
  g: AccessRow,
  byClient: boolean,
): Promise<string> {
  return byClient
    ? clientUnlockCookie(
        { id: g.clientId!, pinHash: g.clientPinHash! },
        env,
        tenantId,
        { secure: isSecure(request) },
      )
    : updateSession(request, g, { unlocked: true }, env, tenantId);
}

export async function unlockGallery(
  request: Request,
  slug: string,
  env: GalleryEnv,
  tenantId: string,
  /** `/:client/:album` POST: the client segment must be the album's client. */
  client?: string,
): Promise<UnlockResult> {
  if (crossSite(request)) return { status: 403, attempt: 0 };

  // The one parse of the body: the PIN and the cosmetic attempt counter.
  const { pin, attempt } = await readGateForm(request);

  const found = await findGalleryWithClient(env, tenantId, slug);
  const g = found?.gallery;
  const ipHash = await clientIpHash(request, env, { prefix64: true });
  // A wrong client segment is as unavailable as an unknown album (no redirect).
  if (
    !isAvailable(g) ||
    !(client === undefined || sameClient(client, found!.clientSlug))
  )
    return refuseUnknown(env, tenantId, ipHash, pin, attempt);
  const lang = asLang(new URL(request.url).searchParams.get("lang"));
  const location =
    galleryPath(g.slug, found!.clientSlug) + (lang ? `?lang=${lang}` : "");
  if (!isPinned(g)) return { status: 303, location };

  // Already unlocked: nothing to verify and never throttled.
  if ((await openGallery(request, g, env, tenantId)) !== null)
    return { status: 303, location };

  const budgets = budgetsOf(g);
  if (!ipHash || !(await takeGuess(env, tenantId, ipHash, budgets)))
    return { status: 429, attempt };
  const match = await matchPins(pin, g.clientPinHash, g.pinHash);
  if (!match.client && !match.own) return { status: 400, attempt };

  await returnGuess(
    env,
    tenantId,
    ipHash,
    budgets,
    !match.client && g.clientPinHash !== null,
  );
  const setCookie = await sessionFor(request, env, tenantId, g, match.client);
  return { status: 303, location, setCookie };
}
