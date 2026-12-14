/**
 * A fake Cloudflare Access: an RSA key pair, a JWKS served through a stubbed
 * `fetch`, and requests that carry the signed JWT (header path) or the
 * `CF_Authorization` cookie, as Access does in front of the admin.
 */
import { vi } from "vitest";
import { resetAccessKeyCache } from "../../app/lib/server/auth";
import { b64urlEncode } from "../../app/lib/server/crypto";

export const TEAM = "team.cloudflareaccess.com";
export const AUD = "aud-tag-123";
const KID = "kid1";
const te = new TextEncoder();

export const accessEnv = { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD };

export async function installAccess() {
  resetAccessKeyCache();
  const pair = (await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const jwk = {
    ...(await crypto.subtle.exportKey("jwk", pair.publicKey)),
    kid: KID,
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ keys: [jwk] })),
  );

  async function jwtFor(email: string): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    const h = b64urlEncode(JSON.stringify({ alg: "RS256", kid: KID }));
    const p = b64urlEncode(
      JSON.stringify({
        aud: [AUD],
        iss: `https://${TEAM}`,
        email,
        exp: now + 300,
        nbf: now - 10,
      }),
    );
    const sig = await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      pair.privateKey,
      te.encode(`${h}.${p}`),
    );
    return `${h}.${p}.${b64urlEncode(new Uint8Array(sig))}`;
  }

  return {
    jwtFor,
    /** A request as Access delivers it for `email` (header + JWT of the same email). */
    async as(url: string, email: string, init: RequestInit = {}) {
      return new Request(url, {
        ...init,
        headers: {
          ...(init.headers as Record<string, string> | undefined),
          "Cf-Access-Authenticated-User-Email": email,
          "Cf-Access-Jwt-Assertion": await jwtFor(email),
        },
      });
    },
    /** A request that carries only the CF_Authorization cookie (the `.data` path). */
    async asCookie(url: string, email: string) {
      return new Request(url, {
        headers: { Cookie: `CF_Authorization=${await jwtFor(email)}` },
      });
    },
  };
}
