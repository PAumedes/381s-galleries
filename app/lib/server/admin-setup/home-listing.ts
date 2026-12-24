import type { TFunction } from "../../../i18n/t";
import {
  deleteTenantSetting,
  getTenantSetting,
  putTenantSetting,
  SETTINGS_KEYS,
} from "../settings";
import { parseBaseDomains } from "../tenant-host";

/** "Show my studio on <domain>" (T7.12): off unless the studio turns it on. */
export interface HomeListing {
  domain: string;
  listed: boolean;
}

type ListingEnv = Pick<Env, "DB" | "TENANT_BASE_DOMAIN">;

/** The platform homepage exists only in multi-tenant mode. */
const platformDomain = (env: ListingEnv): string | undefined =>
  parseBaseDomains(env.TENANT_BASE_DOMAIN)?.[0];

export async function homeListing(
  env: ListingEnv,
  tenantId: string,
): Promise<HomeListing | undefined> {
  const domain = platformDomain(env);
  if (!domain) return;
  const value = await getTenantSetting(env, tenantId, SETTINGS_KEYS.homeListed);
  return { domain, listed: value === "1" };
}

export async function saveHomeListing(
  env: ListingEnv,
  tenantId: string,
  form: FormData,
  t: TFunction,
) {
  const intent = "homeListed";
  if (!platformDomain(env))
    return { intent, ok: false, error: t("admin.msg.unknownAction") };
  if (form.get("listed") === "1")
    await putTenantSetting(env, tenantId, SETTINGS_KEYS.homeListed, "1");
  else await deleteTenantSetting(env, tenantId, SETTINGS_KEYS.homeListed);
  return { intent, ok: true, message: t("admin.msg.homeSaved") };
}
