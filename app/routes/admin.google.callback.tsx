import { env } from "cloudflare:workers";

import { tenantContext } from "../lib/server/context";
import { handleCallback } from "../lib/server/google-auth";
import type { Route } from "./+types/admin.google.callback";

export async function loader({ request, context }: Route.LoaderArgs) {
  return handleCallback(request, env, context.get(tenantContext).id);
}
