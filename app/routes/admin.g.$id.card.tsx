import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { isPinned } from "../lib/server/access";
import { useLoaderData, useRouteLoaderData } from "react-router";

import { schema } from "../db";
import { CardView, type CardLang } from "../components/admin/CardView";
import { asAdminLang, getAdminLang } from "../i18n/lang";
import { metaT, type MetaMatches } from "../i18n/meta";
import { adminHeaders, getStudioName } from "../lib/server/admin";
import { requireAdmin } from "../lib/server/auth";
import { tenantContext } from "../lib/server/context";
import { galleryOf, type RowRef } from "../lib/server/admin-galleries/scope";
import { inTenant } from "../lib/server/tenant-scope";
import { tenantIdOf, type TenantRef } from "../lib/server/tenant";
import { forTenant } from "../lib/server/tenant-db";
import { publicGalleryUrl } from "../lib/server/public-url";
import type { loader as rootLoader } from "../root";
import type { Route } from "./+types/admin.g.$id.card";

export const headers = () => adminHeaders();

export const meta = ({ matches }: MetaMatches) => [
  { title: metaT(matches)("admin.meta.card") },
  { name: "robots", content: "noindex, nofollow" },
];

/**
 * Admin-guarded loader body: 401 non-admin, 404 unknown gallery. The first
 * route on `forTenant` (T7.1); `tenantId` is required (no
 * default: omitting it must not silently mean tenant #1).
 */
export async function cardData(
  request: Request,
  e: Env,
  ref: RowRef,
  tenant: TenantRef,
) {
  const tenantId = tenantIdOf(tenant);
  await requireAdmin(request, e, tenantId);
  const url = new URL(request.url);
  const [g] = await forTenant(e, tenantId)
    .db.select({
      slug: schema.galleries.slug,
      title: schema.galleries.title,
      eventDate: schema.galleries.eventDate,
      pinHash: schema.galleries.pinHash,
      clientPinHash: schema.clients.pinHash,
      clientSlug: schema.clients.slug,
    })
    .from(schema.galleries)
    .leftJoin(
      schema.clients,
      and(
        eq(schema.galleries.clientId, schema.clients.id),
        inTenant(schema.clients, tenantId),
      ),
    )
    .where(galleryOf(tenantId, ref));
  if (!g) throw new Response("Not found", { status: 404 });
  // An explicit ?lang= (es|en) wins; otherwise the admin language.
  const lang: CardLang =
    asAdminLang(url.searchParams.get("lang")) ?? getAdminLang(request);
  return {
    title: g.title,
    eventDate: g.eventDate,
    url: publicGalleryUrl(e, tenant, request, g.slug, g.clientSlug),
    hasPin: isPinned(g),
    studioName: await getStudioName(e, tenant, request),
    lang,
  };
}

export async function loader({ request, params, context }: Route.LoaderArgs) {
  return cardData(
    request,
    env,
    { slug: params.slug },
    context.get(tenantContext),
  );
}

export default function AdminGalleryCard() {
  const logo = useRouteLoaderData<typeof rootLoader>("root")?.logo;
  return <CardView {...useLoaderData<typeof loader>()} logo={logo} />;
}
