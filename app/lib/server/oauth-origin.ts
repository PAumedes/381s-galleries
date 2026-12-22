import { TENANT_1_ID } from "../constants";
import { parseBaseDomains } from "./tenant-host";
import { forPlatform } from "./tenant-db";
import { publicOrigin, validOrigin, validPublicOrigin } from "./public-url";

export const OAUTH_CALLBACK_PATH = "/admin/google/callback";

type OriginEnv = Pick<
  Env,
  "OAUTH_CALLBACK_ORIGIN" | "PUBLIC_ORIGIN" | "TENANT_BASE_DOMAIN"
>;

/**
 * THE one origin Google redirects every tenant to (T7.5), never derived from a
 * tenant Host in multi-tenant mode:
 * - `OAUTH_CALLBACK_ORIGIN` when set (an origin only; unusable = null, no
 *   fallback, so a typo cannot silently send Google somewhere else);
 * - else tenant #1's `PUBLIC_ORIGIN`, today's value (the owner's Google Console
 *   redirect URI does not change);
 * - legacy single-tenant mode with neither: the request's own origin (dev).
 * Null = unusable: the flow answers 400.
 */
export function oauthCallbackOrigin(
  env: Partial<OriginEnv>,
  request: Request,
): string | null {
  const explicit = env.OAUTH_CALLBACK_ORIGIN;
  if (explicit !== undefined && explicit.trim() !== "") {
    try {
      const parsed = new URL(explicit.trim());
      if (parsed.pathname !== "/" || parsed.search || parsed.hash) return null;
    } catch {
      return null;
    }
    return validOrigin(explicit);
  }
  if (parseBaseDomains(env.TENANT_BASE_DOMAIN) !== null) {
    return validPublicOrigin(env);
  }
  return validOrigin(publicOrigin(env, TENANT_1_ID, request));
}

/** The `redirect_uri` registered in Google Cloud. */
export function oauthRedirectUri(
  env: Partial<OriginEnv>,
  request: Request,
): string | null {
  const origin = oauthCallbackOrigin(env, request);
  return origin === null ? null : `${origin}${OAUTH_CALLBACK_PATH}`;
}

/**
 * Where the browser goes back to after the callback: the tenant's OWN host,
 * built from data we hold (tenant #1: its configured origin; others: its
 * subdomain under the first TENANT_BASE_DOMAIN), never from the request's
 * query, Host or a header. Null for an unknown tenant or no base domain.
 */
export async function tenantReturnOrigin(
  env: Partial<OriginEnv> & Pick<Env, "DB">,
  tenantId: string,
  request: Request,
): Promise<string | null> {
  const row = await forPlatform(env)
    .prepare("SELECT subdomain, custom_host FROM tenants WHERE id = ?1")
    .bind(tenantId)
    .first<{ subdomain: string; custom_host: string | null }>();
  if (tenantId === TENANT_1_ID) {
    // Its fixed origin only while the row still resolves there (see canonicalOrigin).
    const tenant = {
      id: TENANT_1_ID,
      subdomain: row?.subdomain,
      customHost: row?.custom_host,
    };
    return validOrigin(publicOrigin(env, tenant, request));
  }
  const base = parseBaseDomains(env.TENANT_BASE_DOMAIN)?.[0];
  if (!base) return null;
  return row ? `https://${row.subdomain}.${base}` : null;
}
