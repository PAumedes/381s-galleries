import { Form } from "react-router";

import { useT } from "../../../i18n/use-t";
import type { GalleryActionResult } from "../../../lib/server/admin-galleries";
import type { EditGallery } from "./types";
import { btnPrimary, Feedback, Section } from "./ui";
import { RowIdField } from "../RowId";

/** Opt-in to the visitors' slideshow (T6.60). */
export function SlideshowSection({
  g,
  busy,
  actionData,
}: {
  g: EditGallery;
  busy: boolean;
  actionData: GalleryActionResult | undefined;
}) {
  const t = useT();
  return (
    <Section title={t("admin.edit.section.slideshow")} help="slideshow-on">
      <Form method="post" className="flex flex-col gap-3">
        <RowIdField />
        <input type="hidden" name="intent" value="slideshow" />
        {/* A checkbox submits nothing when off: the hidden 0 comes first. */}
        <input type="hidden" name="slideshow" value="0" />
        <div className="flex items-start gap-2">
          <input
            id="slideshow"
            type="checkbox"
            name="slideshow"
            value="1"
            defaultChecked={g.slideshow}
            aria-describedby="slideshow-hint"
            className="mt-2.5 size-6 md:mt-1 md:size-4"
          />
          <div>
            <label
              htmlFor="slideshow"
              className="text-small flex min-h-tap items-center md:min-h-0"
            >
              {t("admin.edit.slideshow.label")}
            </label>
            <p id="slideshow-hint" className="text-small text-grey-600">
              {t("admin.edit.slideshow.hint")}
            </p>
          </div>
        </div>
        <div>
          <button type="submit" className={btnPrimary} disabled={busy}>
            {t("admin.edit.slideshow.save")}
          </button>
        </div>
        <Feedback data={actionData} intent="slideshow" />
      </Form>
    </Section>
  );
}
