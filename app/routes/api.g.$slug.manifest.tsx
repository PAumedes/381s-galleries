import { env } from "cloudflare:workers";

import { handleManifest } from "../lib/server/manifest";
import { tenantContext } from "../lib/server/context";
import type { Route } from "./+types/api.g.$slug.manifest";

export async function loader({ request, params, context }: Route.LoaderArgs) {
  return handleManifest(
    request,
    params.slug,
    env,
    context.get(tenantContext).id,
  );
}
