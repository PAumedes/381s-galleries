import {
  assertStrongSecret,
  b64urlEncode,
  hkdfBytes,
  shortMac,
  signToken,
  verifyToken,
} from "./crypto";

/**
 * The OAuth `state` (T7.5): `base64url(json).base64url(HMAC)` carrying the
 * tenant that started the flow, a nonce, the initiating admin (a keyed tag,
 * never the email) and an expiry. It is signed with a key DERIVED from
 * SESSION_SECRET for this one purpose, so a session or unlock cookie signed
 * with the raw secret is never a valid state and the reverse. The nonce is
 * consumed once in D1 by the callback (a cookie set on a tenant host does not
 * reach the fixed callback host).
 */
export const OAUTH_STATE_TTL_SECONDS = 600;
const NONCE_MIN = 32;

type StateEnv = Pick<Env, "SESSION_SECRET">;

export interface OAuthState {
  /** Nonce. */
  n: string;
  /** Tenant id. */
  t: string;
  /** Actor tag of the admin who started the flow. */
  a: string;
  /** Expiry, unix seconds. */
  exp: number;
}

async function stateSecret(env: StateEnv): Promise<string> {
  assertStrongSecret(env.SESSION_SECRET);
  return b64urlEncode(
    await hkdfBytes(
      new TextEncoder().encode(env.SESSION_SECRET) as Uint8Array<ArrayBuffer>,
      "381s-galleries/oauth-state/v1",
    ),
  );
}

/** Keyed, non-reversible tag of the acting admin. */
export async function actorTag(env: StateEnv, actor: string): Promise<string> {
  return shortMac(await stateSecret(env), `oauth-actor:${actor}`);
}

export async function signOAuthState(
  env: StateEnv,
  who: { t: string; a: string },
  ttlSeconds = OAUTH_STATE_TTL_SECONDS,
): Promise<string> {
  const n = b64urlEncode(crypto.getRandomValues(new Uint8Array(32)));
  return signToken(
    { n, t: who.t, a: who.a },
    await stateSecret(env),
    ttlSeconds,
  );
}

/** The verified state, or null (malformed, forged, expired or of another shape). */
export async function verifyOAuthState(
  env: StateEnv,
  raw: string,
): Promise<OAuthState | null> {
  const p = await verifyToken<Partial<OAuthState>>(raw, await stateSecret(env));
  if (
    !p ||
    typeof p.n !== "string" ||
    p.n.length < NONCE_MIN ||
    typeof p.t !== "string" ||
    p.t.trim() === "" ||
    typeof p.a !== "string" ||
    typeof p.exp !== "number"
  ) {
    return null;
  }
  return { n: p.n, t: p.t, a: p.a, exp: p.exp };
}
