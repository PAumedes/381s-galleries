import type { GalleryMode } from "../../../constants";
import { schema } from "../../../../db";
import type { TFunction } from "../../../../i18n/t";
import { forTenant } from "../../tenant-db";
import { galleryOf } from "../scope";
import { done, fail } from "./shared";
import type { GalleryRow } from "./shared";

export async function saveFlags(
  env: Env,
  tenantId: string,
  g: GalleryRow,
  f: FormData,
  t: TFunction,
) {
  const intent = "flags";
  const on = (k: string) => f.get(k) === "1";
  const modeRaw = f.get("mode");
  if (modeRaw !== null && modeRaw !== "proofing" && modeRaw !== "delivery")
    return fail(intent, t("admin.msg.checkFields"), {
      mode: t("admin.msg.modeInvalid"),
    });
  const mode: GalleryMode = modeRaw ?? g.mode;
  await forTenant(env, tenantId)
    .db.update(schema.galleries)
    .set({
      // Prueba: the form disables the download boxes (not submitted), so keep
      // the stored values for when the gallery goes back to Entrega.
      ...(mode === "proofing"
        ? {}
        : {
            allowHighres: on("allowHighres"),
            allowWeb: on("allowWeb"),
            allowIg: on("allowIg"),
            allowBulk: on("allowBulk"),
          }),
      requireEmail: on("requireEmail"),
      mode,
    })
    .where(galleryOf(tenantId, g.id));
  return done(intent, t("admin.msg.optionsSaved"));
}
