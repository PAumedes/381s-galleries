import { env } from "cloudflare:workers";
import { serveClientLogo } from "../lib/server/client-logo";
import { tenantContext } from "../lib/server/context";
import type { Route } from "./+types/brand.client-logo.$client";

/** Resource route: GET /brand/client-logo/:client?v=<token> (a client's logo). */
export async function loader({ request, params, context }: Route.LoaderArgs) {
  return serveClientLogo(
    request,
    env,
    context.get(tenantContext).id,
    params.client,
  );
}
