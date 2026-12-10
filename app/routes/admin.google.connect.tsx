import { env } from "cloudflare:workers";

import { tenantContext } from "../lib/server/context";
import { handleConnect } from "../lib/server/google-auth";
import type { Route } from "./+types/admin.google.connect";

export async function loader({ request, context }: Route.LoaderArgs) {
  return handleConnect(request, env, context.get(tenantContext).id);
}
