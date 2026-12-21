import { NO_STORE, textResponse } from "./http";
import { secureBareResponse } from "./security-headers";
import type { Tenant } from "./tenant";
import { adminLookupUnavailable } from "./tenant-admin";
import { resolveTenant } from "./tenant-resolve";

/**
 * First thing the Worker does for a request that is not a legacy redirect:
 * the tenant of the Host, or the reply for a host that has none. One body and
 * one set of headers for every non-tenant host (unknown, deep, apex,
 * reserved), so a probe cannot tell them apart nor learn a tenant name. The
 * apex landing page is a later decision (404 for now). Only the URL's host is
 * read, never X-Forwarded-Host.
 */
export async function gateTenant(
  request: Request,
  env: Env,
): Promise<{ tenant: Tenant } | { response: Response }> {
  const r = await resolveTenant(env, new URL(request.url).host);
  if (typeof r !== "string") return r;
  // A failed host lookup is not "no such studio": retryable, never cached.
  if (r === "unavailable")
    return { response: secureBareResponse(adminLookupUnavailable()) };
  return {
    response: secureBareResponse(
      textResponse("Not found", 404, { "Cache-Control": NO_STORE }),
    ),
  };
}
