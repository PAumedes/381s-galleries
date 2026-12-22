import type { TFunction } from "../../../i18n/t";
import { TENANT_1_ID } from "../../constants";
import { forPlatform } from "../tenant-db";
import { clearTenantCache } from "../tenant-resolve";
import { findConflicts, isUniqueViolation } from "./conflicts";
import {
  customHostField,
  maxGalleriesField,
  nameField,
  subdomainField,
  type FieldErrors,
  tenantIdField,
} from "./fields";
import { accepted, notFound, refuse, type TenantsActionResult } from "./result";

const INTENT = "save";

/**
 * Edit one tenant: name, subdomain, custom host, gallery cap, all or nothing.
 * Tenant #1's custom host is the legacy-key host its clients already use (and
 * the host the owner is on): it is shown but cannot be changed here (SQL
 * fallback in DEPLOY.md). The in-isolate Host cache is dropped so the change
 * shows at once on this isolate (other isolates within POSITIVE_TTL_MS, 60 s).
 */
export async function saveTenantIntent(
  env: Env,
  form: FormData,
  t: TFunction,
): Promise<TenantsActionResult> {
  const id = tenantIdField(form);
  // Only an empty string clears these two: a post that leaves them out is not a form of ours.
  if (!form.has("customHost") || !form.has("maxGalleries"))
    return refuse(INTENT, t("admin.msg.invalidRequest"), undefined, id);
  const current = await forPlatform(env)
    .prepare("SELECT custom_host FROM tenants WHERE id = ?1")
    .bind(id)
    .first<{ custom_host: string | null }>();
  if (!current) throw notFound();

  const errors: FieldErrors = {};
  const name = nameField(form, t, errors);
  const subdomain = subdomainField(env, id, form, t, errors);
  const customHost = customHostField(env, id, form, t, errors);
  const max = maxGalleriesField(form, t, errors);
  if (
    id === TENANT_1_ID &&
    customHost !== undefined &&
    customHost !== current.custom_host
  )
    errors.customHost = t("admin.tenants.msg.hostOwnerLocked");
  if (subdomain !== undefined && customHost !== undefined) {
    const taken = await findConflicts(env, {
      exceptId: id,
      subdomain,
      customHost,
    });
    if (taken.subdomain)
      errors.subdomain = t("admin.tenants.msg.subdomainTaken");
    if (taken.customHost) errors.customHost = t("admin.tenants.msg.hostTaken");
  }
  if (
    Object.keys(errors).length ||
    name === undefined ||
    subdomain === undefined ||
    customHost === undefined ||
    max === undefined
  )
    return refuse(INTENT, t("admin.msg.checkFields"), errors, id);
  try {
    await forPlatform(env)
      .prepare(
        "UPDATE tenants SET name = ?2, subdomain = ?3, custom_host = ?4, max_galleries = ?5 WHERE id = ?1",
      )
      .bind(id, name, subdomain, customHost, max)
      .run();
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    return refuse(
      INTENT,
      t("admin.msg.checkFields"),
      { subdomain: t("admin.tenants.msg.subdomainTaken") },
      id,
    );
  }
  clearTenantCache();
  return accepted(INTENT, t("admin.tenants.msg.saved"), id);
}
