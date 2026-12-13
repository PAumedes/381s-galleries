import { and, eq } from "drizzle-orm";
import { photoVisible, schema } from "../../../../db";
import type { TFunction } from "../../../../i18n/t";
import { DEVICE_FIELDS } from "../../cover";
import { hasPreview } from "../../tiff";
import { forTenant } from "../../tenant-db";
import { warmCoverPhoto } from "../../warm";
import { galleryOf, inTenant } from "../scope";
import { deviceOf, done, fail } from "./shared";
import type { GalleryActionDeps, GalleryRow } from "./shared";

export async function saveCover(
  env: Env,
  tenantId: string,
  g: GalleryRow,
  f: FormData,
  t: TFunction,
  deps?: GalleryActionDeps,
) {
  const intent = "cover";
  const device = deviceOf(f);
  const raw = f.get("photoId");
  if (!device || (raw !== null && typeof raw !== "string"))
    return fail(intent, t("admin.msg.invalidRequest"));
  const photoId = raw ?? "";
  const db = forTenant(env, tenantId).db;
  const cols = DEVICE_FIELDS[device];
  const clear = { [cols.photo]: null, [cols.fx]: null, [cols.fy]: null };
  if (photoId === "") {
    await db
      .update(schema.galleries)
      .set(clear)
      .where(galleryOf(tenantId, g.id));
    return done(
      intent,
      device === "mobile"
        ? t("admin.msg.coverMobileCleared")
        : t("admin.msg.coverAuto"),
    );
  }
  const [p] = await db
    .select({
      id: schema.photos.id,
      driveHighresId: schema.photos.driveHighresId,
      driveTiffId: schema.photos.driveTiffId,
      driveWebId: schema.photos.driveWebId,
      driveWmId: schema.photos.driveWmId,
    })
    .from(schema.photos)
    .where(
      and(
        inTenant(schema.photos, tenantId),
        eq(schema.photos.id, photoId),
        eq(schema.photos.galleryId, g.id),
        photoVisible,
      ),
    );
  if (!p) return fail(intent, t("admin.msg.coverNotInGallery"));
  // A TIFF-only photo with no image to show would never be served as a cover.
  if (!hasPreview(p, g.mode === "proofing"))
    return fail(intent, t("admin.msg.coverNoPreview"));
  // A new photo resets that device's focal point to the center.
  await db
    .update(schema.galleries)
    .set({ ...clear, [cols.photo]: p.id })
    .where(galleryOf(tenantId, g.id));
  // The new cover is about to be looked at (here and by clients): fill R2 for
  // that photo in the background so nobody waits for a cold Drive fetch.
  if (deps?.ctx && deps.drive)
    deps.ctx.waitUntil(
      warmCoverPhoto(env, tenantId, deps.drive, g.id, p.id).catch(() => {
        // Best effort: the first view just streams from Drive as before.
      }),
    );
  return done(
    intent,
    device === "mobile"
      ? t("admin.msg.coverMobileSaved")
      : t("admin.msg.coverSaved"),
  );
}
