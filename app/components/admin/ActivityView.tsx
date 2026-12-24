import { Link } from "react-router";

import { useT } from "../../i18n/use-t";
import { Breakdown } from "./activity/Breakdown";
import { Card } from "./activity/Card";
import { DownloadsTable } from "./activity/DownloadsTable";
import { FilterForm } from "./activity/FilterForm";
import type { ActivityViewData } from "./activity/types";
import { usePendingActivity } from "./activity/use-pending-activity";
import { VisitsTable } from "./activity/VisitsTable";
import { GalleryPageHeader } from "./GalleryPageHeader";
import { GalleryTabs } from "./GalleryTabs";
import { PendingList } from "./PendingList";
import { Spinner } from "./Spinner";
import { adminGalleryPath } from "../../lib/admin-paths";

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
  const t = useT();
  const base = adminGalleryPath(data.gallery.slug);
  const f = data.filters;
  const moreQs = new URLSearchParams();
  if (f.visitor) moreQs.set("visitor", f.visitor);
  if (f.size) moreQs.set("size", f.size);
  if (data.next) moreQs.set("cursor", data.next);
  const { shown, pending, loadingOlder } = usePendingActivity(f, data.next);
  return (
    <div className="flex flex-col gap-8">
      <GalleryPageHeader title={data.gallery.title} />
      <GalleryTabs slug={data.gallery.slug} current="actividad" />

      <SummaryCards summary={data.summary} />

      <Breakdown data={data.breakdown} />

      <section className="flex flex-col gap-4">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <FilterForm data={data} shown={shown} />
          <a
            href={`${base}/activity.csv`}
            data-tap
            className="text-micro border-ink border px-4 py-2 uppercase"
          >
            {t("admin.activity.exportCsv")}
          </a>
        </div>

        <PendingList pending={pending}>
          {data.rows.length === 0 ? (
            <p className="text-small text-grey-700">
              {t("admin.activity.noDownloads")}
            </p>
          ) : (
            <DownloadsTable rows={data.rows} />
          )}
        </PendingList>
        {data.next ? (
          <Link
            to={`${base}/activity?${moreQs.toString()}`}
            aria-disabled={pending || undefined}
            onClick={(e) => {
              // Modified clicks open a new tab and leave this page alone.
              if (pending && !(e.ctrlKey || e.metaKey || e.shiftKey))
                e.preventDefault();
            }}
            className="text-micro text-ink inline-flex items-center gap-2 self-start underline uppercase aria-disabled:opacity-50"
          >
            {loadingOlder && <Spinner />}
            {t("admin.activity.older")}
          </Link>
        ) : null}
      </section>

      <LatestVisits views={data.views} />
    </div>
  );
}
