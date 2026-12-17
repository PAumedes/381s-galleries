import { env } from "cloudflare:workers";

import { getAdminLang } from "../i18n/lang";
import { activityCsv } from "../lib/server/admin-activity";
import { requireAdmin } from "../lib/server/auth";
import { tenantIdOf, type TenantRef } from "../lib/server/tenant";
import { getTenantBrand } from "../lib/server/tenant-brand";
import { tenantContext } from "../lib/server/context";
import type { Route } from "./+types/admin.g.$id.activity-csv";

/** `/admin/g/:id/activity.csv` resource route (no component). */
export async function csvResponse(
  request: Request,
  e: Env,
  id: string,
  tenant: TenantRef,
) {
  const tenantId = tenantIdOf(tenant);
  await requireAdmin(request, e, tenantId);
  const { timezone } = await getTenantBrand(e, tenant, request);
  const res = await activityCsv(
    e,
    tenantId,
    id,
    getAdminLang(request),
    timezone,
  );
  if (!res) throw new Response("Not found", { status: 404 });
  return res;
}

export async function loader({ request, params, context }: Route.LoaderArgs) {
  return csvResponse(request, env, params.id, context.get(tenantContext));
}
