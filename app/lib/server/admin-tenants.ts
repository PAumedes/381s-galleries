import { requestT } from "../../i18n/dictionaries";
import { str } from "./admin-galleries/actions/shared";
import { addAdminIntent, removeAdminIntent } from "./admin-tenants/admins";
import { createTenantIntent } from "./admin-tenants/create";
import { deleteTenantIntent } from "./admin-tenants/delete";
import { listTenants } from "./admin-tenants/list";
import {
  requirePlatformOwner,
  requirePlatformOwnerAction,
} from "./admin-tenants/owner";
import { refuse, type TenantsActionResult } from "./admin-tenants/result";
import { saveTenantIntent } from "./admin-tenants/save";
import { readLogoForm } from "./logo-form";
import { parseBaseDomains } from "./tenant-host";

export type { TenantListItem } from "./admin-tenants/list";
export type { DeleteTotals, TenantsActionResult } from "./admin-tenants/result";
export { isPlatformTenant } from "./admin-tenants/owner";

/** Largest form body of the manager: a few short fields (names, emails, a counter). */
export const TENANTS_FORM_MAX_BYTES = 16 * 1024;

/** `/admin/tenants`: every tenant with its usage. Platform owner only. */
export async function tenantsListData(
  request: Request,
  env: Env,
  tenantId: string,
) {
  await requirePlatformOwner(request, env, tenantId);
  return {
    tenants: await listTenants(env),
    baseDomain: parseBaseDomains(env.TENANT_BASE_DOMAIN)?.[0] ?? null,
  };
}

/** POST `/admin/tenants`: create | save | adminAdd | adminRemove | delete. Platform owner only. */
export async function tenantsAction(
  request: Request,
  env: Env,
  tenantId: string,
): Promise<TenantsActionResult> {
  await requirePlatformOwnerAction(request, env, tenantId);
  const t = requestT(request);
  const form = await readLogoForm(request, TENANTS_FORM_MAX_BYTES);
  if (!form) return refuse("", t("admin.msg.invalidRequest"));
  const intent = str(form, "intent");
  switch (intent) {
    case "create":
      return createTenantIntent(env, form, t);
    case "save":
      return saveTenantIntent(env, form, t);
    case "adminAdd":
      return addAdminIntent(env, form, t);
    case "adminRemove":
      return removeAdminIntent(env, form, t);
    case "delete":
      return deleteTenantIntent(env, form, t);
    default:
      return refuse(intent, t("admin.msg.unknownAction"));
  }
}
