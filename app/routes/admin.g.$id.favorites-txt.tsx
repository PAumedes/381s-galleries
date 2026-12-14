import { env } from "cloudflare:workers";

import { getAdminLang } from "../i18n/lang";
import { favoritesTxt } from "../lib/server/admin-activity";
import { requireAdmin } from "../lib/server/auth";
import { tenantContext } from "../lib/server/context";
import type { Route } from "./+types/admin.g.$id.favorites-txt";

/** `/admin/g/:id/favorites.txt[?visitor=<id>]` resource route (no component). */
export async function txtResponse(
  request: Request,
  e: Env,
  id: string,
  tenantId: string,
) {
  await requireAdmin(request, e, tenantId);
  const visitor = new URL(request.url).searchParams.get("visitor");
  const res = await favoritesTxt(
    e,
    tenantId,
    id,
    visitor || null,
    getAdminLang(request),
  );
  if (!res) throw new Response("Not found", { status: 404 });
  return res;
}

export async function loader({ request, params, context }: Route.LoaderArgs) {
  return txtResponse(request, env, params.id, context.get(tenantContext).id);
}
