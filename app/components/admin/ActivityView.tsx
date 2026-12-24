import { useT } from "../../i18n/use-t";
import { Breakdown } from "./activity/Breakdown";
import { Card } from "./activity/Card";
import { DownloadsSection } from "./activity/DownloadsSection";
import type { ActivityViewData } from "./activity/types";
import { VisitsTable } from "./activity/VisitsTable";
import { GalleryPageHeader } from "./GalleryPageHeader";
import { GalleryTabs } from "./GalleryTabs";

export type { ActivityViewData } from "./activity/types";

/** Visit, email-visitor and download counters. */
function SummaryCards({
  summary: s,
}: {
  summary: ActivityViewData["summary"];
}) {
  const t = useT();
  return (
    <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
      <Card label={t("admin.activity.visits")} value={s.views} />
      <Card label={t("admin.activity.visitorsWithEmail")} value={s.visitors} />
      <Card label={t("admin.activity.photosDownloaded")} value={s.photos} />
      <Card label={t("admin.activity.fullDownloads")} value={s.bulks} />
    </div>
  );
}

function LatestVisits({ views }: { views: ActivityViewData["views"] }) {
  const t = useT();
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-micro text-grey-700 uppercase">
        {t("admin.activity.latestVisits")}
      </h2>
      {views.length === 0 ? (
        <p className="text-small text-grey-700">
          {t("admin.activity.noVisits")}
        </p>
      ) : (
        <VisitsTable views={views} />
      )}
    </section>
  );
}

export function ActivityView({ data }: { data: ActivityViewData }) {
  return (
    <div className="flex flex-col gap-8">
      <GalleryPageHeader title={data.gallery.title} />
      <GalleryTabs slug={data.gallery.slug} current="actividad" />

      <SummaryCards summary={data.summary} />

      <Breakdown data={data.breakdown} />

      <DownloadsSection data={data} />

      <LatestVisits views={data.views} />
    </div>
  );
}
