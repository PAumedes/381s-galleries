import { adminActors, requireAdmin } from "./auth";
import { forTenant } from "./tenant-db";
import { NO_STORE } from "./http";
import { badRequest, type FlowEnv } from "./google-oauth-flow";
import {
  exchangeCode,
  GoogleExchangeError,
  type CallbackReason,
  type FetchImpl,
} from "./google-token";
import {
  OAUTH_CALLBACK_PATH,
  oauthCallbackOrigin,
  oauthRedirectUri,
  tenantReturnOrigin,
} from "./oauth-origin";
import { actorTag, verifyOAuthState } from "./oauth-state";
import { SETTINGS_KEYS } from "./settings";

/**
 * Is this request the OAuth callback? Only a GET of the exact path on the ONE
 * fixed callback origin (the URL's own origin; a Host or forwarded header is
 * never read). The Worker asks BEFORE the tenant gate: the callback host need
 * not be a tenant host.
 */
export function isOAuthCallbackRequest(
  request: Request,
  env: Partial<FlowEnv>,
): boolean {
  if (request.method !== "GET") return false;
  const url = new URL(request.url);
  if (url.pathname !== OAUTH_CALLBACK_PATH) return false;
  return url.origin === oauthCallbackOrigin(env, request);
}

/**
 * The callback. The tenant comes ONLY from the verified `state`; the admin
 * (Cloudflare Access identity of this request) must be an admin of that tenant
 * AND the one who started the flow; the nonce is consumed once in that
 * tenant's settings. Throws a 401 Response for a non-admin.
 */
export async function handleCallback(
  request: Request,
  env: FlowEnv,
  fetchImpl?: FetchImpl,
): Promise<Response> {
  if (!isOAuthCallbackRequest(request, env)) {
    return new Response("Not found", {
      status: 404,
      headers: { "Cache-Control": NO_STORE },
    });
  }
  const url = new URL(request.url);
  const param = url.searchParams.get("state");
  const state = param ? await verifyOAuthState(env, param) : null;
  const redirectUri = oauthRedirectUri(env, request);
  if (!state || !redirectUri) return badRequest();
  const tenantId = state.t;
  const origin = await tenantReturnOrigin(env, tenantId, request);
  if (!origin) return badRequest();
  await requireAdmin(request, env, tenantId);
  const tag = await Promise.all(
    (await adminActors(request, env, tenantId)).map((a) => actorTag(env, a)),
  );
  if (!tag.includes(state.a)) return badRequest();
  if (!(await consumeState(env, tenantId, state.n, state.exp))) {
    return badRequest();
  }
  const back = (query: string) =>
    new Response(null, {
      status: 302,
      headers: {
        Location: `${origin}/admin?${query}`,
        "Cache-Control": NO_STORE,
      },
    });
  const fail = (reason: CallbackReason) => {
    console.error(`google oauth callback failed: ${reason}`);
    return back(`google=error&reason=${reason}`);
  };
  const code = url.searchParams.get("code");
  if (url.searchParams.has("error")) return fail("denied");
  if (!code) return badRequest();
  try {
    await exchangeCode(env, tenantId, code, redirectUri, fetchImpl);
  } catch (err) {
    return fail(err instanceof GoogleExchangeError ? err.reason : "exchange");
  }
  return back("google=connected");
}

/** `handleCallback` for the Worker: a thrown 401/503 Response is the answer, never cached. */
export async function serveOAuthCallback(
  request: Request,
  env: FlowEnv,
  fetchImpl?: FetchImpl,
): Promise<Response> {
  try {
    return await handleCallback(request, env, fetchImpl);
  } catch (err) {
    if (!(err instanceof Response)) throw err;
    const headers = new Headers(err.headers);
    headers.set("Cache-Control", NO_STORE);
    return new Response(err.body, { status: err.status, headers });
  }
}

/** Marks the tenant's state nonce used; false if it was already consumed. */
async function consumeState(
  env: Pick<Env, "DB">,
  tenantId: string,
  nonce: string,
  expSec: number,
): Promise<boolean> {
  const nowSec = Math.floor(Date.now() / 1000);
  const db = forTenant(env, tenantId);
  await db
    .prepare(
      "DELETE FROM settings WHERE tenant_id = ?3 AND key LIKE ?1 AND CAST(value AS INTEGER) < ?2",
    )
    .bind(`${SETTINGS_KEYS.oauthStateUsedPrefix}%`, nowSec, tenantId)
    .run();
  const r = await db
    .prepare(
      "INSERT INTO settings (tenant_id, key, value) VALUES (?3, ?1, ?2) ON CONFLICT(tenant_id, key) DO NOTHING",
    )
    .bind(
      `${SETTINGS_KEYS.oauthStateUsedPrefix}${nonce}`,
      String(expSec),
      tenantId,
    )
    .run();
  return r.meta.changes > 0;
}
