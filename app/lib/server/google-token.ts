import { and, eq, inArray } from "drizzle-orm";
import { getDb, schema } from "../../db";
import { decryptSecret, encryptSecret } from "./crypto";
import { TENANT_1_ID } from "../constants";
import {
  SETTINGS_KEYS,
  deleteTenantSetting,
  getSetting,
  getTenantSetting,
  putTenantSetting,
} from "./settings";
import { forTenant } from "./tenant-db";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
export const SCOPE = "https://www.googleapis.com/auth/drive.readonly";
const REFRESH_KEY = SETTINGS_KEYS.googleRefreshToken;
const ACCESS_KEY = SETTINGS_KEYS.googleAccessToken;
const EXPIRY_MARGIN_MS = 300_000;

export type GoogleEnv = Pick<
  Env,
  "DB" | "TOKEN_KEY" | "GOOGLE_CLIENT_ID" | "GOOGLE_CLIENT_SECRET"
>;
export type FetchImpl = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

export class GoogleAuthError extends Error {
  constructor(public readonly code: "reconnect_required") {
    super(code);
    this.name = "GoogleAuthError";
  }
}

export type CallbackReason =
  "denied" | "state" | "exchange" | "no_refresh_token" | "scope";

export class GoogleExchangeError extends Error {
  constructor(
    public readonly reason: "exchange" | "no_refresh_token" | "scope",
  ) {
    super(reason);
    this.name = "GoogleExchangeError";
  }
}

async function cacheAccessToken(
  env: GoogleEnv,
  tenantId: string,
  token: string,
  expiresInSec: number,
  nowMs: number,
  /** When set, write only if the stored refresh token still equals this. */
  onlyIfRefresh?: string,
) {
  const expiresAt = nowMs + expiresInSec * 1000 - EXPIRY_MARGIN_MS;
  const value = await encryptSecret(
    JSON.stringify({ token, expiresAt }),
    env.TOKEN_KEY,
  );
  if (onlyIfRefresh === undefined) {
    await putTenantSetting(env, tenantId, ACCESS_KEY, value);
    return;
  }
  await forTenant(env, tenantId)
    .prepare(
      "INSERT INTO settings (tenant_id, key, value) SELECT ?1, ?2, ?3 WHERE EXISTS (SELECT 1 FROM settings WHERE tenant_id = ?1 AND key = ?4 AND value = ?5) ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value",
    )
    .bind(tenantId, ACCESS_KEY, value, REFRESH_KEY, onlyIfRefresh)
    .run();
}

function validAccess(body: TokenResponse): body is TokenResponse & {
  access_token: string;
  expires_in: number;
} {
  return (
    typeof body.access_token === "string" &&
    body.access_token.length > 0 &&
    typeof body.expires_in === "number" &&
    Number.isFinite(body.expires_in) &&
    body.expires_in > 0
  );
}

function tokenRequest(env: GoogleEnv, params: Record<string, string>) {
  return {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      ...params,
    }).toString(),
  } satisfies RequestInit;
}

interface TokenResponse {
  access_token?: unknown;
  refresh_token?: unknown;
  expires_in?: unknown;
  scope?: unknown;
}

export async function exchangeCode(
  env: GoogleEnv,
  code: string,
  redirectUri: string,
  fetchImpl: FetchImpl = fetch,
): Promise<void> {
  const res = await fetchImpl(
    TOKEN_URL,
    tokenRequest(env, {
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
    }),
  );
  if (!res.ok) throw new GoogleExchangeError("exchange");
  const body = (await res.json().catch(() => ({}))) as TokenResponse;
  if (typeof body.refresh_token !== "string" || !body.refresh_token) {
    throw new GoogleExchangeError("no_refresh_token");
  }
  const granted = new Set(
    typeof body.scope === "string"
      ? body.scope.split(/\s+/).filter(Boolean)
      : [],
  );
  if (granted.size !== 1 || !granted.has(SCOPE)) {
    throw new GoogleExchangeError("scope");
  }
  if (!validAccess(body)) throw new GoogleExchangeError("exchange");
  // T7.2h/T7.5: the OAuth callback will carry its tenant; until then tenant #1.
  await putTenantSetting(
    env,
    TENANT_1_ID,
    REFRESH_KEY,
    await encryptSecret(body.refresh_token, env.TOKEN_KEY),
  );
  await cacheAccessToken(
    env,
    TENANT_1_ID,
    body.access_token,
    body.expires_in,
    Date.now(),
  );
}

/** One refresh in flight PER TENANT: sharing it would hand one tenant another's access token. */
const inflight = new Map<string, Promise<string>>();

async function refresh(
  env: GoogleEnv,
  tenantId: string,
  fetchImpl: FetchImpl,
  now: () => number,
): Promise<string> {
  const enc = await getTenantSetting(env, tenantId, REFRESH_KEY);
  if (!enc) throw new GoogleAuthError("reconnect_required");
  let refreshToken: string;
  try {
    if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(enc)) {
      throw new Error("malformed ciphertext");
    }
    refreshToken = await decryptSecret(enc, env.TOKEN_KEY);
  } catch (err) {
    // Only a malformed value or an AES-GCM auth failure means "rotated key";
    // key-format/config errors propagate and leave the row untouched.
    const rotated =
      (err instanceof Error && err.message === "malformed ciphertext") ||
      (err instanceof Error && err.name === "OperationError");
    if (!rotated) throw err;
    await disconnectIfStored(env, tenantId, enc);
    throw new GoogleAuthError("reconnect_required");
  }
  const res = await fetchImpl(
    TOKEN_URL,
    tokenRequest(env, {
      grant_type: "refresh_token",
      refresh_token: refreshToken,
    }),
  );
  const body = (await res.json().catch(() => ({}))) as TokenResponse & {
    error?: unknown;
  };
  if (body.error === "invalid_grant") {
    await disconnectIfStored(env, tenantId, enc);
    throw new GoogleAuthError("reconnect_required");
  }
  if (!res.ok || !validAccess(body)) {
    throw new Error("google token refresh failed");
  }
  await cacheAccessToken(
    env,
    tenantId,
    body.access_token,
    body.expires_in,
    now(),
    enc,
  );
  return body.access_token;
}

/** Compare-and-set disconnect: only if the row still holds `enc`. */
async function disconnectIfStored(
  env: GoogleEnv,
  tenantId: string,
  enc: string,
) {
  const r = await forTenant(env, tenantId)
    .prepare(
      "DELETE FROM settings WHERE tenant_id = ?1 AND key = ?2 AND value = ?3",
    )
    .bind(tenantId, REFRESH_KEY, enc)
    .run();
  if (r.meta.changes > 0) {
    await deleteTenantSetting(env, tenantId, ACCESS_KEY);
  }
}

interface AccessOptions {
  forceRefresh?: boolean;
  fetchImpl?: FetchImpl;
  now?: () => number;
}

/** The access token of ONE tenant's Google connection (its own refresh token, cache and in-flight refresh). */
export async function getTenantAccessToken(
  env: GoogleEnv,
  tenantId: string,
  opts: AccessOptions = {},
): Promise<string> {
  const now = opts.now ?? Date.now;
  if (!opts.forceRefresh) {
    const enc = await getTenantSetting(env, tenantId, ACCESS_KEY);
    if (enc) {
      try {
        const c = JSON.parse(await decryptSecret(enc, env.TOKEN_KEY)) as {
          token?: unknown;
          expiresAt?: unknown;
        };
        if (
          typeof c.token === "string" &&
          typeof c.expiresAt === "number" &&
          c.expiresAt > now()
        ) {
          return c.token;
        }
      } catch {
        // unreadable cache: fall through to refresh
      }
    }
  }
  let pending = inflight.get(tenantId);
  if (!pending) {
    pending = refresh(env, tenantId, opts.fetchImpl ?? fetch, now).finally(
      () => {
        inflight.delete(tenantId);
      },
    );
    inflight.set(tenantId, pending);
  }
  return pending;
}

/** Tenant #1's token for the callers not converted yet (T7.2e/f/i/h pass their tenant). */
export const getAccessToken = (env: GoogleEnv, opts: AccessOptions = {}) =>
  getTenantAccessToken(env, TENANT_1_ID, opts);

export async function isGoogleConnected(env: GoogleEnv): Promise<boolean> {
  return (await getSetting(env, REFRESH_KEY)) !== undefined;
}

/** `isGoogleConnected` for one tenant (T7.2b); T7.2h/T7.5 make the whole module per tenant. */
export async function isGoogleConnectedFor(
  env: GoogleEnv,
  tenantId: string,
): Promise<boolean> {
  return (await getTenantSetting(env, tenantId, REFRESH_KEY)) !== undefined;
}

export async function disconnectGoogle(env: GoogleEnv): Promise<void> {
  await getDb(env as Env)
    .delete(schema.settings)
    .where(inArray(schema.settings.key, [REFRESH_KEY, ACCESS_KEY]));
}

/** `disconnectGoogle` for one tenant: only its own two token rows. */
export async function disconnectGoogleFor(
  env: GoogleEnv,
  tenantId: string,
): Promise<void> {
  await forTenant(env, tenantId)
    .db.delete(schema.settings)
    .where(
      and(
        eq(schema.settings.tenantId, tenantId),
        inArray(schema.settings.key, [REFRESH_KEY, ACCESS_KEY]),
      ),
    );
}
