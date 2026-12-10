import { env } from "cloudflare:workers";

import { handleGenericManifest } from "../lib/server/manifest";
import { tenantContext } from "../lib/server/context";
import type { Route } from "./+types/manifest";

export async function loader({ request, context }: Route.LoaderArgs) {
  return handleGenericManifest(request, env, context.get(tenantContext).id);
}
