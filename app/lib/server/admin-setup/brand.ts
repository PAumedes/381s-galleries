import type { TFunction } from "../../../i18n/t";
import { parseTimezone } from "../../studio-time";
import {
  deleteTenantSetting,
  putTenantSetting,
  SETTINGS_KEYS,
} from "../settings";
import { validStudioName } from "../tenant-brand";

type Saved = { intent: string; ok: boolean; error?: string; message?: string };

const fail = (error: string): Saved => ({ intent: "studio", ok: false, error });

/**
 * Setup form "studio": the tenant's display name and, when the form carries
 * one, its timezone (missing field = unchanged, empty = back to the default of
 * the tenant). Everything is validated before anything is written.
 */
export async function saveBrand(
  env: Pick<Env, "DB">,
  tenantId: string,
  form: FormData,
  t: TFunction,
): Promise<Saved> {
  const name = validStudioName(String(form.get("studioName") ?? ""));
  if (!name) return fail(t("admin.msg.nameLength"));
  const raw = form.get("timezone");
  const zone = raw === null ? undefined : String(raw).trim();
  const parsed = zone ? parseTimezone(zone) : null;
  if (zone && !parsed) return fail(t("admin.msg.timezoneInvalid"));
  await putTenantSetting(env, tenantId, SETTINGS_KEYS.studioName, name);
  if (parsed)
    await putTenantSetting(env, tenantId, SETTINGS_KEYS.studioTimezone, parsed);
  else if (zone === "")
    await deleteTenantSetting(env, tenantId, SETTINGS_KEYS.studioTimezone);
  return { intent: "studio", ok: true, message: t("admin.msg.nameSaved") };
}
