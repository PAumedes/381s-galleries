import { adminActors, requireAdmin } from "./auth";
import { assertTenantId } from "./tenant";
import { NO_STORE, textResponse } from "./http";
import { actorTag, signOAuthState } from "./oauth-state";
import { oauthRedirectUri } from "./oauth-origin";
import { SCOPE, type GoogleEnv } from "./google-token";

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";

export function buildAuthUrl(
  env: Pick<Env, "GOOGLE_CLIENT_ID">,
  redirectUri: string,
  state: string,
): string {
  const u = new URL(AUTH_URL);
  u.search = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: SCOPE,
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "false",
    state,
  }).toString();
  return u.toString();
}

export type FlowEnv = GoogleEnv &
  Pick<Env, "PUBLIC_ORIGIN" | "OAUTH_CALLBACK_ORIGIN" | "TENANT_BASE_DOMAIN"> &
  Parameters<typeof requireAdmin>[1] &
  Pick<Env, "SESSION_SECRET">;

export const badRequest = () =>
  textResponse("Bad request", 400, { "Cache-Control": NO_STORE });

/**
 * Starts the flow for `tenantId` (the Host's tenant) on ANY tenant host. Throws
 * a 401 Response for non-admins of that tenant. Google always returns to the
 * ONE fixed callback; the tenant travels in the signed `state` (no cookie: a
 * cookie of this host would not reach the callback host).
 */
export async function handleConnect(
  request: Request,
  env: FlowEnv,
  tenantId: string,
): Promise<Response> {
  await requireAdmin(request, env, tenantId);
  assertTenantId(tenantId);
  const redirectUri = oauthRedirectUri(env, request);
  const actor = (await adminActors(request, env, tenantId))[0];
  if (!redirectUri || actor === undefined) return badRequest();
  const state = await signOAuthState(env, {
    t: tenantId,
    a: await actorTag(env, actor),
  });
  return new Response(null, {
    status: 302,
    headers: {
      Location: buildAuthUrl(env, redirectUri, state),
      "Cache-Control": NO_STORE,
    },
  });
}
