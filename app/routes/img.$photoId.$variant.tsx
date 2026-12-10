import { env } from "cloudflare:workers";
import { executionContext, tenantContext } from "../lib/server/context";
import { getTenantDrive } from "../lib/server/drive-factory";
import { serveImage } from "../lib/server/images";
import type { Route } from "./+types/img.$photoId.$variant";

/** Resource route: GET /img/:photoId/:variant (loader only). */
export async function loader({ request, params, context }: Route.LoaderArgs) {
  const tenantId = context.get(tenantContext).id;
  return serveImage(request, params, env, context.get(executionContext), {
    drive: getTenantDrive(env, tenantId),
    tenantId,
  });
}
