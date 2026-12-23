import { schema } from "../../db";
import { requestT } from "../../i18n/dictionaries";
import { adminAction } from "./admin";
import { isDeleting } from "./gallery-delete";
import { forTenant } from "./tenant-db";
import { tenantIdOf, type TenantRef } from "./tenant";
import { getTenantBrand } from "./tenant-brand";
import { galleryOf } from "./admin-galleries/scope";
import { deleteIntent } from "./admin-galleries/actions/delete";
import { saveDetails } from "./admin-galleries/actions/details";
import { saveDesign } from "./admin-galleries/actions/design";
import { saveFlags } from "./admin-galleries/actions/flags";
import { saveHome } from "./admin-galleries/actions/home";
import { saveSlideshow } from "./admin-galleries/actions/slideshow";
import { saveVersioning } from "./admin-galleries/actions/versioning";
import { changeStatus } from "./admin-galleries/actions/status";
import { savePin } from "./admin-galleries/actions/pin";
import { saveCover } from "./admin-galleries/actions/cover";
import { saveFocus } from "./admin-galleries/actions/focus";
import { reorder } from "./admin-galleries/actions/reorder";
import { fail, str } from "./admin-galleries/actions/shared";
import type {
  GalleryActionDeps,
  GalleryActionResult,
  GalleryRow,
} from "./admin-galleries/actions/shared";

// Public facade: the intents live one per file in admin-galleries/.
export { countGalleries, listGalleries } from "./admin-galleries/list";
export type { GalleryListRow } from "./admin-galleries/list";
export { loadGalleryEdit, photoSetVersion } from "./admin-galleries/edit";
export type { EditPhoto } from "./admin-galleries/edit";
export type {
  GalleryActionDeps,
  GalleryActionResult,
  GalleryRow,
} from "./admin-galleries/actions/shared";
export {
  isConstraintError,
  SLUG_MAX,
  TITLE_MAX,
} from "./admin-galleries/actions/details";
export { PIN_MAX, PIN_MIN } from "./admin-galleries/actions/pin";
export { REORDER_CHUNK } from "./admin-galleries/actions/reorder";

/**
 * `id` null = the row the form names in `rowId`. `deps.onRow` learns which row
 * it was and its slug once the action is done.
 */
export async function galleryAction(
  request: Request,
  env: Env,
  tenant: TenantRef,
  id: string | null,
  deps?: GalleryActionDeps,
): Promise<GalleryActionResult> {
  const tenantId = tenantIdOf(tenant);
  await adminAction(request, env, tenantId);
  const t = requestT(request);
  const form = await request.formData().catch(() => null);
  const rowId = id ?? (form ? str(form, "rowId") : "");
  // An id of another tenant is a missing id: the same 404.
  const [g] = await forTenant(env, tenantId)
    .db.select()
    .from(schema.galleries)
    .where(galleryOf(tenantId, rowId));
  if (!g) throw new Response("Not found", { status: 404 });
  if (!form) return fail("", t("admin.msg.invalidRequest"));
  const result = await runIntent(request, env, tenant, g, form, deps);
  const renamed = result.intent === "details" && result.ok;
  const slug = renamed ? str(form, "slug").trim().toLowerCase() : g.slug;
  deps?.onRow?.({ rowId, rowSlug: slug });
  return result;
}

async function runIntent(
  request: Request,
  env: Env,
  tenant: TenantRef,
  g: GalleryRow,
  form: FormData,
  deps?: GalleryActionDeps,
): Promise<GalleryActionResult> {
  const tenantId = tenantIdOf(tenant);
  const t = requestT(request);
  const intent = str(form, "intent");
  if (intent === "delete") return deleteIntent(env, tenantId, g, form, t);
  // A gallery being deleted accepts nothing else.
  if (await isDeleting(env, tenantId, g.driveFolderId))
    return fail(intent, t("admin.msg.stale"));
  switch (intent) {
    case "details":
      return saveDetails(
        env,
        tenantId,
        g,
        form,
        t,
        (await getTenantBrand(env, tenant, request)).timezone,
      );
    case "design":
      return saveDesign(env, tenantId, g, form, t);
    case "flags":
      return saveFlags(env, tenantId, g, form, t);
    case "home":
      return saveHome(env, tenantId, g, form, t);
    case "slideshow":
      return saveSlideshow(env, tenantId, g, form, t);
    case "versioning":
      return saveVersioning(env, tenantId, g, form, t);
    case "status":
      return changeStatus(env, tenantId, g, str(form, "to"), t, deps);
    case "pin":
      return savePin(env, tenantId, g, form, t);
    case "cover":
      return saveCover(env, tenantId, g, form, t, deps);
    case "focus":
      return saveFocus(env, tenantId, g, form, t);
    case "reorder":
      return reorder(env, tenantId, g, form, t);
    default:
      return fail(intent, t("admin.msg.unknownAction"));
  }
}
