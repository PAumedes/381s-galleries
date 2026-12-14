import { and, eq, inArray } from "drizzle-orm";
import { schema } from "../../db";
import {
  SETTINGS_KEYS,
  deleteTenantSetting,
  getTenantSetting,
  putTenantSetting,
} from "./settings";
import { assertTenantId } from "./tenant";
import { forTenant } from "./tenant-db";
import {
  decryptTenantSecret,
  sealTenantSecret,
  writesV2,
} from "./token-crypto";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
export const SCOPE = "https://www.googleapis.com/auth/drive.readonly";
const REFRESH_KEY = SETTINGS_KEYS.googleRefreshToken;
const ACCESS_KEY = SETTINGS_KEYS.googleAccessToken;
const EXPIRY_MARGIN_MS = 300_000;

export type GoogleEnv = Pick<
  Env,
  | "DB"
  | "TOKEN_KEY"
  | "GOOGLE_CLIENT_ID"
  | "GOOGLE_CLIENT_SECRET"
  | "TOKEN_V2_TENANT1"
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
  const value = await sealTenantSecret(
    env,
    tenantId,
    ACCESS_KEY,
    JSON.stringify({ token, expiresAt }),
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
  tenantId: string,
  code: string,
  redirectUri: string,
  fetchImpl: FetchImpl = fetch,
): Promise<void> {
  assertTenantId(tenantId); // before the one-time code is posted to Google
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
  await putTenantSetting(
    env,
    tenantId,
    REFRESH_KEY,
    await sealTenantSecret(env, tenantId, REFRESH_KEY, body.refresh_token),
  );
  await cacheAccessToken(
    env,
    tenantId,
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
  let opened: { plain: string; legacy: boolean };
  try {
    opened = await decryptTenantSecret(
      enc,
      env.TOKEN_KEY,
      tenantId,
      REFRESH_KEY,
    );
  } catch (err) {
    // Fail closed and NON-destructive: a row that does not open (wrong key,
    // another tenant's ciphertext, tampering) is never deleted here, so a
    // restored key or a fixed deploy recovers it; the admin can reconnect,
    // which overwrites it. A bad TOKEN_KEY is a config error and propagates.
    if (err instanceof Error && err.message.startsWith("TOKEN_KEY must")) {
      throw err;
    }
    throw new GoogleAuthError("reconnect_required");
  }
  const refreshToken = opened.plain;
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
  // Opt-in (TOKEN_V2_TENANT1): the previous release cannot read v2.
  if (opened.legacy && writesV2(env, tenantId))
    await upgradeLegacyRefresh(env, tenantId, enc, refreshToken);
  return body.access_token;
}

/**
 * Lazy migration of tenant #1's pre-T7.5 refresh token to the v2 envelope (only with TOKEN_V2_TENANT1=1),
 * only if the row still holds the value that was read (a reconnect that raced
 * the refresh wins).
 */
async function upgradeLegacyRefresh(
  env: GoogleEnv,
  tenantId: string,
  legacy: string,
  plain: string,
) {
  const value = await sealTenantSecret(env, tenantId, REFRESH_KEY, plain);
  await forTenant(env, tenantId)
    .prepare(
      "UPDATE settings SET value = ?3 WHERE tenant_id = ?1 AND key = ?2 AND value = ?4",
    )
    .bind(tenantId, REFRESH_KEY, value, legacy)
    .run();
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
        const c = JSON.parse(
          (await decryptTenantSecret(enc, env.TOKEN_KEY, tenantId, ACCESS_KEY))
            .plain,
        ) as {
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

/** True when the tenant has stored a Google refresh token. */
export async function isGoogleConnectedFor(
  env: GoogleEnv,
  tenantId: string,
): Promise<boolean> {
  return (await getTenantSetting(env, tenantId, REFRESH_KEY)) !== undefined;
}

/** Drops the tenant's two token rows (never another tenant's). */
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
