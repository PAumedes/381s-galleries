import { redirect } from "react-router";
import { adminClientPath, adminGalleryPath } from "../admin-paths";
import { adminHeaders } from "./admin";
import { clientRowAction } from "./admin-clients";
import { flashCookie } from "./admin-flash";
import { galleryAction, type GalleryActionDeps } from "./admin-galleries";
import type { TenantRef } from "./tenant";

/**
 * Form posts to the slug addresses. The row is the one the form names
 * (`rowId`), never whoever holds the URL's slug now. When the row's slug is not
 * the URL's (renamed by this save, or meanwhile), redirect to its address.
 */
function follow<R extends { intent: string; ok: boolean }>(
  request: Request,
  urlSlug: string,
  row: { result: R; rowId: string; rowSlug: string | null },
  pathOf: (slug: string) => string,
): R {
  const { result, rowId, rowSlug } = row;
  if (rowSlug === null || rowSlug.toLowerCase() === urlSlug.toLowerCase())
    return result;
  throw redirect(pathOf(rowSlug) + new URL(request.url).search, {
    status: 303,
    headers: {
      ...adminHeaders(),
      "Set-Cookie": flashCookie(request, rowId, result),
    },
  });
}

export async function galleryPost(
  request: Request,
  env: Env,
  tenant: TenantRef,
  urlSlug: string,
  deps?: GalleryActionDeps,
) {
  let row = { rowId: "", rowSlug: urlSlug };
  const result = await galleryAction(request, env, tenant, null, {
    ...deps,
    onRow: (r) => (row = r),
  });
  return follow(request, urlSlug, { result, ...row }, adminGalleryPath);
}

export async function clientPost(
  request: Request,
  env: Env,
  tenantId: string,
  urlSlug: string,
) {
  const row = await clientRowAction(request, env, tenantId, null);
  return follow(request, urlSlug, row, adminClientPath);
}
