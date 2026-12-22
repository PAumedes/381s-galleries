import { env } from "cloudflare:workers";

import { ClientEditView } from "../components/admin/clients/ClientEditView";
import { metaT, type MetaMatches } from "../i18n/meta";
import { adminHeaders } from "../lib/server/admin";
import { tenantContext } from "../lib/server/context";
import { clientEditData } from "../lib/server/admin-clients";
import { clientPost } from "../lib/server/admin-post";
import type { Route } from "./+types/admin.clients.$id";

export const headers = () => adminHeaders();

export const meta = ({ matches }: MetaMatches) => [
  { title: metaT(matches)("admin.meta.clientEdit") },
];

export async function loader({ request, params, context }: Route.LoaderArgs) {
  const tenantId = context.get(tenantContext).id;
  return clientEditData(request, env, tenantId, { slug: params.slug });
}

export async function action({ request, params, context }: Route.ActionArgs) {
  const tenantId = context.get(tenantContext).id;
  return clientPost(request, env, tenantId, params.slug);
}

export default function AdminClientEdit({
  loaderData,
  actionData,
}: Route.ComponentProps) {
  return (
    <ClientEditView
      client={loaderData.client}
      albums={loaderData.albums}
      publicPage={loaderData.publicPage}
      actionData={actionData ?? loaderData.flash}
    />
  );
}
