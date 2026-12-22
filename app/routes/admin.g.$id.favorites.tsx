import { env } from "cloudflare:workers";

import { FavoritesView } from "../components/admin/FavoritesView";
import { metaT, type MetaMatches } from "../i18n/meta";
import { adminHeaders } from "../lib/server/admin";
import { loadFavoritesAdmin } from "../lib/server/admin-activity";
import { requireAdmin } from "../lib/server/auth";
import { tenantContext } from "../lib/server/context";
import type { RowRef } from "../lib/server/tenant-scope";
import type { Route } from "./+types/admin.g.$id.favorites";

export const headers = () => adminHeaders();

export const meta = ({ matches }: MetaMatches) => [
  { title: metaT(matches)("admin.meta.favorites") },
];

/** Admin-guarded loader body: 401 for non-admins, 404 for an unknown gallery. */
export async function favoritesData(
  request: Request,
  e: Env,
  ref: RowRef,
  tenantId: string,
) {
  await requireAdmin(request, e, tenantId);
  const data = await loadFavoritesAdmin(e, tenantId, ref);
  if (!data) throw new Response("Not found", { status: 404 });
  return data;
}

export async function loader({ request, params, context }: Route.LoaderArgs) {
  return favoritesData(
    request,
    env,
    { slug: params.slug },
    context.get(tenantContext).id,
  );
}

export default function AdminFavorites({ loaderData }: Route.ComponentProps) {
  return <FavoritesView data={loaderData} />;
}
