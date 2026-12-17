import { NO_STORE, textResponse } from "./http";
import { isOAuthCallbackRequest } from "./google-oauth-callback";
import { subdomainOrigin } from "./public-url";
import { secureBareResponse } from "./security-headers";
import { TENANT_1_ID } from "./tenant";
import { classifyHost, parseBaseDomains } from "./tenant-host";
import { resolveTenant } from "./tenant-resolve";

/**
 * T7.10: once tenant #1 lives on `<subdomain>.<TENANT_BASE_DOMAIN>`, its old
 * `custom_host` only redirects there, so the links
 * already shared keep working.
 *
 * Opt-in: `LEGACY_HOST_REDIRECT` exactly "1" AND multi-tenant mode. Otherwise
 * this is a no-op that makes no query.
 *
 * - GET/HEAD: 308 to the same path and query on tenant #1's subdomain origin,
 *   built from the `tenants` row and the env, never from Host or a forwarded
 *   header. The target is a fixed origin + the request path, so it cannot name
 *   another host; a path that starts with "//" (also after URL normalisation
 *   of backslashes and dot segments) is refused with a 404 anyway.
 * - Any other method: 421. A form posted from a page loaded on the old host
 *   would arrive without its cookies and Origin on the new one; failing is
 *   safer than replaying a body there.
 * - The fixed OAuth callback (GET, exact path, on the callback origin) is
 *   exempt: it must keep working until Google's redirect URI is switched.
 * - Only a host that is exactly tenant #1's custom_host is redirected; any
 *   other host (tenants, apex, unknown) falls through to the tenant gate.
 *
 * Cookies and PIN sessions do not carry to the new host: visitors enter the
 * PIN once more.
 */
export async function oldHostRedirect(
  request: Request,
  env: Env,
): Promise<Response | null> {
  if (env.LEGACY_HOST_REDIRECT !== "1") return null;
  const bases = parseBaseDomains(env.TENANT_BASE_DOMAIN);
  if (bases === null || bases.length === 0) return null;
  const url = new URL(request.url);
  const host = classifyHost(url.host, bases);
  if (host.kind !== "external") return null;
  if (isOAuthCallbackRequest(request, env)) return null;
  const found = await resolveTenant(env, url.host);
  if (typeof found === "string" || found.tenant.id !== TENANT_1_ID) return null;
  if (found.tenant.customHost !== host.host) return null;
  const origin = subdomainOrigin(env, found.tenant.subdomain);
  if (origin === null) return null;

  const safe = request.method === "GET" || request.method === "HEAD";
  if (!safe) return reply(textResponse("Misdirected Request", 421));
  if (url.pathname.startsWith("//")) {
    return reply(textResponse("Not found", 404));
  }
  const target = new URL(url.pathname + url.search, origin);
  if (target.origin !== origin) return reply(textResponse("Not found", 404));
  return reply(
    new Response(null, { status: 308, headers: { Location: target.href } }),
  );
}

function reply(res: Response): Response {
  res.headers.set("Cache-Control", NO_STORE);
  return secureBareResponse(res);
}
