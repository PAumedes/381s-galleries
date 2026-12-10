import { env } from "cloudflare:workers";
import { tenantContext } from "../lib/server/context";
import { serveLogo } from "../lib/server/logo";
import type { Route } from "./+types/brand.logo.$variant";

/** Resource route: GET /brand/logo/:variant (the configured studio logo). */
export async function loader({ request, params, context }: Route.LoaderArgs) {
  return serveLogo(request, params.variant, env, context.get(tenantContext).id);
}
