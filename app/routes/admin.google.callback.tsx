import { env } from "cloudflare:workers";

import { handleCallback } from "../lib/server/google-auth";
import type { Route } from "./+types/admin.google.callback";

/**
 * The Worker answers the callback on the fixed host before the tenant gate
 * (`serveOAuthCallback`). Reaching this route means a tenant host asked for
 * it: `handleCallback` answers 404 there. The tenant is never read from the
 * request, only from the signed state.
 */
export async function loader({ request }: Route.LoaderArgs) {
  return handleCallback(request, env);
}
