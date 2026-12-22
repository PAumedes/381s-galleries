import { env } from "cloudflare:workers";

import { adminHeaders } from "../lib/server/admin";
import { legacyGalleryRedirect } from "../lib/server/admin-legacy";
import { tenantContext } from "../lib/server/context";
import type { Route } from "./+types/admin.g.$id.legacy";

export const headers = () => adminHeaders();

/** Old `/admin/g/:id[/...]` addresses: GET redirects to the slug address. */
export async function loader({ request, params, context }: Route.LoaderArgs) {
  const tenantId = context.get(tenantContext).id;
  return legacyGalleryRedirect(request, env, tenantId, params.id, params["*"]);
}

/** A component (not a resource route), so the 404 is the usual error page. */
export default function AdminLegacyGallery() {
  return null;
}
