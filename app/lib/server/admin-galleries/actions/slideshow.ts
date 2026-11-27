import { eq } from "drizzle-orm";
import { getDb, schema } from "../../../../db";
import type { TFunction } from "../../../../i18n/t";
import { done, fail } from "./shared";
import type { GalleryRow } from "./shared";

/**
 * "Presentación" (T6.60): turns `galleries.slideshow` on or off. Only "1"/"0".
 * Nothing else changes: the flag rides in the open payload from the next page
 * load on (pages are never cached).
 */
export async function saveSlideshow(
  env: Env,
  g: GalleryRow,
  f: FormData,
  t: TFunction,
) {
  const intent = "slideshow";
  // The form posts a hidden 0 first and the checkbox 1 after it: the last wins.
  const raw = f.getAll("slideshow").at(-1);
  if (raw !== "1" && raw !== "0")
    return fail(intent, t("admin.msg.checkFields"), {
      slideshow: t("admin.msg.valueInvalid"),
    });
  const on = raw === "1";
  if (g.slideshow !== on)
    await getDb(env)
      .update(schema.galleries)
      .set({ slideshow: on })
      .where(eq(schema.galleries.id, g.id));
  return done(
    intent,
    on ? t("admin.msg.slideshowOn") : t("admin.msg.slideshowOff"),
  );
}
