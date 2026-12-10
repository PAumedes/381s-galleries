import type { TFunction } from "../../../i18n/t";
import { done, fail } from "../admin-galleries/actions/shared";
import { removeClientLogo, saveClientLogo } from "../client-logo";
import { ClientError } from "../clients";
import { LOGO_ERRORS, readLogoFile } from "../logo-form";
import type { ClientActionResult } from "./errors";

const notFound = () => new Response("Not found", { status: 404 });

/** Upload or replace the client's one logo; the bytes decide the type. */
export async function logoSetIntent(
  env: Env,
  tenantId: string,
  id: string,
  f: FormData,
  t: TFunction,
): Promise<ClientActionResult> {
  const file = await readLogoFile(f);
  if ("error" in file) return fail("logoSet", t(file.error));
  try {
    const saved = await saveClientLogo(env, tenantId, id, file.bytes);
    if (!saved.ok)
      return fail(
        "logoSet",
        saved.error === "conflict"
          ? t("admin.clients.msg.logoConflict")
          : t(LOGO_ERRORS[saved.error]),
      );
  } catch (err) {
    if (err instanceof ClientError && err.code === "notFound") throw notFound();
    throw err;
  }
  return done("logoSet", t("admin.clients.msg.logoSaved"));
}

/** "Quitar logo": the studio logo shows again; the stored object is deleted. */
export async function logoRemoveIntent(
  env: Env,
  tenantId: string,
  id: string,
  t: TFunction,
): Promise<ClientActionResult> {
  if (!(await removeClientLogo(env, tenantId, id))) throw notFound();
  return done("logoRemove", t("admin.clients.msg.logoRemoved"));
}
