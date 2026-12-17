import { env } from "cloudflare:workers";

import { TenantsView } from "../components/admin/tenants/TenantsView";
import { metaT, type MetaMatches } from "../i18n/meta";
import { adminHeaders } from "../lib/server/admin";
import { tenantsAction, tenantsListData } from "../lib/server/admin-tenants";
import { tenantContext } from "../lib/server/context";
import type { Route } from "./+types/admin.tenants";

export const headers = () => adminHeaders();

export const meta = ({ matches }: MetaMatches) => [
  { title: metaT(matches)("admin.meta.tenants") },
];

/** Platform owner only (tenant #1's admins on tenant #1's host): every other admin gets a 404. */
export async function loader({ request, context }: Route.LoaderArgs) {
  return tenantsListData(request, env, context.get(tenantContext).id);
}

export async function action({ request, context }: Route.ActionArgs) {
  return tenantsAction(request, env, context.get(tenantContext).id);
}

export default function AdminTenants({
  loaderData,
  actionData,
}: Route.ComponentProps) {
  return <TenantsView data={loaderData} actionData={actionData} />;
}
