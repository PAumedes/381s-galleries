import { env } from "cloudflare:workers";

import { AdminGalleryPreview } from "../components/admin/AdminGalleryPreview";
import { schema } from "../db";
import { tenantContext } from "../lib/server/context";
import { forTenant } from "../lib/server/tenant-db";
import { galleryOf, type RowRef } from "../lib/server/admin-galleries/scope";
import { metaT, type MetaMatches } from "../i18n/meta";
import { adminHeaders } from "../lib/server/admin";
import { requireAdmin } from "../lib/server/auth";
import {
  accessSelect,
  clientOfGallery,
  isPinned,
  withClientPin,
} from "../lib/server/access";
import { buildOpenData } from "../lib/server/gallery";
import { isExpired } from "../lib/server/time";
import type { Route } from "./+types/admin.g.$id.preview";

/**
 * GET /admin/galleries/:slug/preview: the real client gallery, for the owner only, in
 * any state (draft, PIN, archived, expired). Outside the admin layout (no
 * shell) and read-only: it never logs a view, never creates a visitor or a
 * session cookie, and the page talks to no public API (favourites stay in
 * memory, downloads are off). Images come from `/admin/img` (admin-guarded,
 * `no-store`), watermarked in Prueba like the client sees them.
 */
export const headers = () => adminHeaders();

export const meta = (args?: { matches?: MetaMatches["matches"] }) => [
  ...(args?.matches
    ? [{ title: metaT(args.matches)("admin.preview.metaTitle") }]
    : []),
  { name: "robots", content: "noindex, nofollow" },
];

/** Admin-guarded loader body: 401 for non-admins (first), 404 for an unknown id. */
export async function previewData(
  request: Request,
  e: Env,
  ref: RowRef,
  tenantId: string,
) {
  await requireAdmin(request, e, tenantId);
  const [row] = await forTenant(e, tenantId)
    .db.select(accessSelect)
    .from(schema.galleries)
    .leftJoin(schema.clients, clientOfGallery(tenantId))
    .where(galleryOf(tenantId, ref));
  if (!row) throw new Response("Not found", { status: 404 });
  const g = withClientPin(row);
  const { gallery, photos } = await buildOpenData(e, tenantId, g);
  return {
    id: g.id,
    status: g.status,
    hasPin: isPinned(g),
    expired: isExpired(g.expiresAt),
    gallery,
    photos,
  };
}

export async function loader({ request, params, context }: Route.LoaderArgs) {
  return previewData(
    request,
    env,
    { slug: params.slug },
    context.get(tenantContext).id,
  );
}

export default function AdminPreviewPage({ loaderData }: Route.ComponentProps) {
  return <AdminGalleryPreview data={loaderData} />;
}
