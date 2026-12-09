import { schema } from "../../../../db";
import type { TFunction } from "../../../../i18n/t";
import { SETTINGS_KEYS } from "../../settings";
import { forTenant } from "../../tenant-db";
import { galleryOf } from "../scope";
import { done, fail } from "./shared";
import type { GalleryRow } from "./shared";

/**
 * "Versiones" (T6.53b2): turns `galleries.versioning` on or off. Only "1"/"0".
 * The next sync reads the album's versions (sync-version-rows.ts); nothing
 * else about the gallery changes.
 */
export async function saveVersioning(
  env: Env,
  tenantId: string,
  g: GalleryRow,
  f: FormData,
  t: TFunction,
) {
  const intent = "versioning";
  // The form posts a hidden 0 first and the checkbox 1 after it: the last wins.
  const raw = f.getAll("versioning").at(-1);
  if (raw !== "1" && raw !== "0")
    return fail(intent, t("admin.msg.checkFields"), {
      versioning: t("admin.msg.valueInvalid"),
    });
  const on = raw === "1";
  // Nothing to re-read when the value is the one already stored.
  if (g.versioning === on)
    return done(
      intent,
      on ? t("admin.msg.versionsOn") : t("admin.msg.versionsOff"),
    );
  const tdb = forTenant(env, tenantId);
  await tdb.db
    .update(schema.galleries)
    .set({ versioning: on })
    .where(galleryOf(tenantId, g.id));
  // Drive may report no change after the switch: forget the changes token so
  // the next sync rescans and reads (or drops) the versions.
  // The token of THIS tenant's Drive only (settings are per tenant).
  await tdb
    .prepare("DELETE FROM settings WHERE tenant_id = ?1 AND key = ?2")
    .bind(tenantId, SETTINGS_KEYS.driveChangesToken)
    .run();
  return done(
    intent,
    on ? t("admin.msg.versionsOn") : t("admin.msg.versionsOff"),
  );
}
