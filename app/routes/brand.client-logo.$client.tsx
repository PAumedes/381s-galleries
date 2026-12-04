import { env } from "cloudflare:workers";
import { serveClientLogo } from "../lib/server/client-logo";
import type { Route } from "./+types/brand.client-logo.$client";

/** Resource route: GET /brand/client-logo/:client?v=<token> (a client's logo). */
export async function loader({ request, params }: Route.LoaderArgs) {
  return serveClientLogo(request, params.client, env);
}
