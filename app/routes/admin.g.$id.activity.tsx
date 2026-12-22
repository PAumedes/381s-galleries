import { env } from "cloudflare:workers";

import { ActivityView } from "../components/admin/ActivityView";
import { metaT, type MetaMatches } from "../i18n/meta";
import { adminHeaders } from "../lib/server/admin";
import { loadActivity } from "../lib/server/admin-activity";
import { requireAdmin } from "../lib/server/auth";
import { tenantContext } from "../lib/server/context";
import type { RowRef } from "../lib/server/tenant-scope";
import type { Route } from "./+types/admin.g.$id.activity";

export const headers = () => adminHeaders();

export const meta = ({ matches }: MetaMatches) => [
  { title: metaT(matches)("admin.meta.activity") },
];

/** Admin-guarded loader body: 401 for non-admins, 404 for an unknown gallery. */
export async function activityData(
  request: Request,
  e: Env,
  ref: RowRef,
  tenantId: string,
) {
  await requireAdmin(request, e, tenantId);
  const data = await loadActivity(
    e,
    tenantId,
    ref,
    new URL(request.url).searchParams,
  );
  if (!data) throw new Response("Not found", { status: 404 });
  return data;
}

export async function loader({ request, params, context }: Route.LoaderArgs) {
  return activityData(
    request,
    env,
    { slug: params.slug },
    context.get(tenantContext).id,
  );
}

export default function AdminActivity({ loaderData }: Route.ComponentProps) {
  return <ActivityView data={loaderData} />;
}
