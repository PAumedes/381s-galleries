import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { useLoaderData, useRouteLoaderData } from "react-router";

import { schema } from "../db";
import { CardView, type CardLang } from "../components/admin/CardView";
import { asAdminLang, getAdminLang } from "../i18n/lang";
import { metaT, type MetaMatches } from "../i18n/meta";
import { adminHeaders, getStudioName } from "../lib/server/admin";
import { requireAdmin } from "../lib/server/auth";
import { tenantContext } from "../lib/server/context";
import { TENANT_1_ID } from "../lib/server/tenant";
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
 * route on `forTenant` (T7.1); `tenantId` defaults to tenant #1 until T7.2
 * makes every caller pass it.
 */
export async function cardData(
  request: Request,
  e: Env,
  id: string,
  tenantId: string = TENANT_1_ID,
) {
  await requireAdmin(request, e);
  const url = new URL(request.url);
  const [g] = await forTenant(e, tenantId)
    .db.select({
      slug: schema.galleries.slug,
      title: schema.galleries.title,
      eventDate: schema.galleries.eventDate,
      pinHash: schema.galleries.pinHash,
      clientSlug: schema.clients.slug,
    })
    .from(schema.galleries)
    .leftJoin(schema.clients, eq(schema.galleries.clientId, schema.clients.id))
    .where(eq(schema.galleries.id, id));
  if (!g) throw new Response("Not found", { status: 404 });
  // An explicit ?lang= (es|en) wins; otherwise the admin language.
  const lang: CardLang =
    asAdminLang(url.searchParams.get("lang")) ?? getAdminLang(request);
  return {
    title: g.title,
    eventDate: g.eventDate,
    url: publicGalleryUrl(e, request, g.slug, g.clientSlug),
    hasPin: g.pinHash !== null,
    studioName: await getStudioName(e, request),
    lang,
  };
}

export async function loader({ request, params, context }: Route.LoaderArgs) {
  return cardData(request, env, params.id, context.get(tenantContext).id);
}

export default function AdminGalleryCard() {
  const logo = useRouteLoaderData<typeof rootLoader>("root")?.logo;
  return <CardView {...useLoaderData<typeof loader>()} logo={logo} />;
}
