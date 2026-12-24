import { NO_STORE, textResponse } from "./http";
import { secureBareResponse } from "./security-headers";
import type { Tenant } from "./tenant";
import { adminLookupUnavailable } from "./tenant-admin";
import { resolveTenant } from "./tenant-resolve";

/**
 * First thing the Worker does for a request that is not a legacy redirect:
 * the tenant of the Host, the base domain when the Host is the platform apex
 * (no tenant: apex.ts decides what it serves), or the reply for a host that has
 * neither. One body and one set of headers for every such host (unknown, deep,
 * reserved), so a probe cannot tell them apart nor learn a tenant name. Only
 * the URL's host is read, never X-Forwarded-Host.
 */
export async function gateTenant(
  request: Request,
  env: Env,
): Promise<{ tenant: Tenant } | { apex: string } | { response: Response }> {
  const url = new URL(request.url);
  const r = await resolveTenant(env, url.host);
  if (typeof r !== "string") return r;
  // The apex IS the base domain (the URL lowercases; the FQDN dot is dropped).
  if (r === "apex") return { apex: url.hostname.replace(/\.$/, "") };
  // A failed host lookup is not "no such studio": retryable, never cached.
  if (r === "unavailable")
    return { response: secureBareResponse(adminLookupUnavailable()) };
  return { response: genericNotFound() };
}

/** The one 404 of hosts and apex paths that serve nothing. */
export const genericNotFound = (): Response =>
  secureBareResponse(
    textResponse("Not found", 404, { "Cache-Control": NO_STORE }),
  );
