import { redirect } from "react-router";
import { schema } from "../../db";
import { adminGalleryPath } from "../admin-paths";
import { adminHeaders } from "./admin";
import { galleryOf } from "./admin-galleries/scope";
import { requireAdmin } from "./auth";
import { forTenant } from "./tenant-db";

/** The gallery pages that had an `/admin/g/:id/...` address ("" = editor). */
const PAGES: readonly string[] = [
  "",
  "activity",
  "favorites",
  "activity.csv",
  "favorites.txt",
  "card",
  "preview",
];

/**
 * 302 from `/admin/g/:id[/page]` to the slug address, same query. Admin first
 * (401); an unknown or other-tenant id, or an unknown page, is a 404.
 */
export async function legacyGalleryRedirect(
  request: Request,
  env: Env,
  tenantId: string,
  id: string,
  page: string,
): Promise<never> {
  await requireAdmin(request, env, tenantId);
  // `/admin/g/:id/card/` is the card page too.
  const sub = page.replace(/\/+$/, "");
  const [g] = PAGES.includes(sub)
    ? await forTenant(env, tenantId)
        .db.select({ slug: schema.galleries.slug })
        .from(schema.galleries)
        .where(galleryOf(tenantId, id))
    : [];
  if (!g) throw new Response("Not found", { status: 404 });
  const to = adminGalleryPath(g.slug, sub) + new URL(request.url).search;
  throw redirect(to, { status: 302, headers: adminHeaders() });
}
