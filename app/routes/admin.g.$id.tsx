import { env } from "cloudflare:workers";
import { useActionData } from "react-router";

import { GalleryEditView } from "../components/admin/GalleryEditView";
import { metaT, type MetaMatches } from "../i18n/meta";
import { adminHeaders } from "../lib/server/admin";
import { readFlash } from "../lib/server/admin-flash";
import {
  loadGalleryEdit,
  type GalleryActionResult,
} from "../lib/server/admin-galleries";
import { galleryPost } from "../lib/server/admin-post";
import type { RowRef } from "../lib/server/tenant-scope";
import { requireAdmin } from "../lib/server/auth";
import { executionContext, tenantContext } from "../lib/server/context";
import { getTenantDrive } from "../lib/server/drive-factory";
import { getTenantBrand } from "../lib/server/tenant-brand";
import { tenantIdOf, type TenantRef } from "../lib/server/tenant";
import { publicOrigin } from "../lib/server/public-url";
import type { Route } from "./+types/admin.g.$id";

export const headers = () => adminHeaders();

export const meta = ({ matches }: MetaMatches) => [
  { title: metaT(matches)("admin.meta.edit") },
];

/** Admin-guarded loader body: 401 for non-admins, 404 for an unknown gallery. */
export async function editData(
  request: Request,
  e: Env,
  ref: RowRef,
  tenant: TenantRef,
) {
  const tenantId = tenantIdOf(tenant);
  await requireAdmin(request, e, tenantId);
  const { timezone } = await getTenantBrand(e, tenant, request);
  const data = await loadGalleryEdit(e, tenantId, ref, timezone);
  if (!data) throw new Response("Not found", { status: 404 });
  const flash = readFlash<GalleryActionResult>(request, data.gallery.id);
  return {
    ...data,
    origin: publicOrigin(e, tenant, request),
    ...(flash && { flash }),
  };
}

export async function loader({ request, params, context }: Route.LoaderArgs) {
  const tenant = context.get(tenantContext);
  return editData(request, env, { slug: params.slug }, tenant);
}

export async function action({ request, params, context }: Route.ActionArgs) {
  // A cover save warms R2 for that photo in the background (never in mock
  // mode: the mock Drive serves placeholders).
  const tenant = context.get(tenantContext);
  const tenantId = tenant.id;
  const warm =
    env.DRIVE_MODE === "mock"
      ? undefined
      : {
          ctx: context.get(executionContext),
          drive: getTenantDrive(env, tenantId),
        };
  return galleryPost(request, env, tenant, params.slug, warm);
}

export default function AdminGalleryEdit({ loaderData }: Route.ComponentProps) {
  const actionData = useActionData<typeof action>();
  return (
    <GalleryEditView
      data={loaderData}
      origin={loaderData.origin}
      actionData={actionData ?? loaderData.flash}
    />
  );
}
