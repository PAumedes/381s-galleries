import { redirect } from "react-router";
import { getTenantSetting, putSetting, SETTINGS_KEYS } from "../settings";

/** True once the owner chose "No mostrar más" on the admin home banner. */
export async function wizardDismissed(
  env: Env,
  tenantId: string,
): Promise<boolean> {
  return (
    (await getTenantSetting(env, tenantId, SETTINGS_KEYS.wizardDismissed)) ===
    "1"
  );
}

/** Remembers the choice (one `settings` row, no new table) and goes to `to`. */
export async function dismissWizard(env: Env, to: string): Promise<never> {
  await putSetting(env, SETTINGS_KEYS.wizardDismissed, "1");
  throw redirect(to, 303);
}
