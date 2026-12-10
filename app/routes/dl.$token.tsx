import { env } from "cloudflare:workers";
import { tenantContext } from "../lib/server/context";
import { getTenantDrive } from "../lib/server/drive-factory";
import { serveDownload } from "../lib/server/downloads";
import type { Route } from "./+types/dl.$token";

/** Resource route: GET/HEAD /dl/:token (loader only; HEAD runs the loader). */
export async function loader({ request, params, context }: Route.LoaderArgs) {
  const tenantId = context.get(tenantContext).id;
  return serveDownload(request, params.token, env, {
    drive: getTenantDrive(env, tenantId),
    tenantId,
  });
}
