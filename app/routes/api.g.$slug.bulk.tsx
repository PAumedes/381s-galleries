import { env } from "cloudflare:workers";

import { tenantContext } from "../lib/server/context";
import { handleBulk } from "../lib/server/downloads";
import type { Route } from "./+types/api.g.$slug.bulk";
import { methodNotAllowed } from "../lib/server/http";

export async function action({ request, params, context }: Route.ActionArgs) {
  if (request.method !== "POST") {
    return methodNotAllowed("POST");
  }
  return handleBulk(request, params.slug, env, context.get(tenantContext).id);
}
