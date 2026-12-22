import type { TFunction } from "../../../i18n/t";
import { forPlatform } from "../tenant-db";
import { legacyTenant } from "../tenant";
import { parseBaseDomains } from "../tenant-host";
import { clearTenantCache } from "../tenant-resolve";
import { findConflicts, isUniqueViolation } from "./conflicts";
import { nameField, subdomainField, type FieldErrors } from "./fields";
import { accepted, refuse, type TenantsActionResult } from "./result";

const INTENT = "create";

/** New tenant: name + subdomain. Locale and timezone start as the owner's defaults; it has no admin until one is added. */
export async function createTenantIntent(
  env: Env,
  form: FormData,
  t: TFunction,
): Promise<TenantsActionResult> {
  if (!parseBaseDomains(env.TENANT_BASE_DOMAIN)?.length)
    return refuse(INTENT, t("admin.tenants.msg.noBaseDomain"));
  const errors: FieldErrors = {};
  const name = nameField(form, t, errors);
  const subdomain = subdomainField(env, undefined, form, t, errors);
  const taken = t("admin.tenants.msg.subdomainTaken");
  if (
    subdomain !== undefined &&
    (await findConflicts(env, { subdomain, customHost: null })).subdomain
  )
    errors.subdomain = taken;
  if (
    name === undefined ||
    subdomain === undefined ||
    Object.keys(errors).length
  )
    return refuse(INTENT, t("admin.msg.checkFields"), errors);
  try {
    await forPlatform(env)
      .prepare(
        "INSERT INTO tenants (id, subdomain, name, timezone, locale) VALUES (?1, ?2, ?3, ?4, 'es')",
      )
      .bind(crypto.randomUUID(), subdomain, name, legacyTenant(env).timezone)
      .run();
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    return refuse(INTENT, t("admin.msg.checkFields"), { subdomain: taken });
  }
  clearTenantCache();
  return accepted(INTENT, t("admin.tenants.msg.created", { name }));
}
