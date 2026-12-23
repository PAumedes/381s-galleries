import { env } from "cloudflare:workers";

import { getAdminLang } from "../i18n/lang";
import { favoritesTxt } from "../lib/server/admin-activity";
import { requireAdmin } from "../lib/server/auth";
import { tenantContext } from "../lib/server/context";
import type { RowRef } from "../lib/server/tenant-scope";
import type { Route } from "./+types/admin.g.$id.favorites-txt";

/** `/admin/galleries/:slug/favorites.txt[?visitor=<id>]` resource route (no component). */
export async function txtResponse(
  request: Request,
  e: Env,
  ref: RowRef,
  tenantId: string,
) {
  await requireAdmin(request, e, tenantId);
  const visitor = new URL(request.url).searchParams.get("visitor");
  const res = await favoritesTxt(
    e,
    tenantId,
    ref,
    visitor || null,
    getAdminLang(request),
  );
  if (!res) throw new Response("Not found", { status: 404 });
  return res;
}

export async function loader({ request, params, context }: Route.LoaderArgs) {
  return txtResponse(
    request,
    env,
    { slug: params.slug },
    context.get(tenantContext).id,
  );
}
