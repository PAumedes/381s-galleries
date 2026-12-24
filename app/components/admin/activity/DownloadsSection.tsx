import { Link } from "react-router";

import { useT } from "../../../i18n/use-t";
import { adminGalleryPath } from "../../../lib/admin-paths";
import { PendingList } from "../PendingList";
import { Spinner } from "../Spinner";
import { DownloadsTable } from "./DownloadsTable";
import { FilterForm } from "./FilterForm";
import type { ActivityViewData } from "./types";
import { usePendingActivity } from "./use-pending-activity";

/** Link to the next (older) page; inert while any load is on its way. */
function OlderLink({
  to,
  pending,
  loading,
}: {
  to: string;
  pending: boolean;
  /** This link's page is the one loading. */
  loading: boolean;
}) {
  const t = useT();
  return (
    <Link
      to={to}
      aria-disabled={pending || undefined}
      onClick={(e) => {
        // Modified clicks (new tab, download) leave this page alone.
        if (pending && !(e.ctrlKey || e.metaKey || e.shiftKey || e.altKey))
          e.preventDefault();
      }}
      className="text-micro text-ink inline-flex items-center gap-2 self-start underline uppercase aria-disabled:opacity-50"
    >
      {loading && <Spinner />}
      {t("admin.activity.older")}
    </Link>
  );
}

/** Filters, CSV export and one page of downloads. */
export function DownloadsSection({ data }: { data: ActivityViewData }) {
  const t = useT();
  const base = adminGalleryPath(data.gallery.slug);
  const f = data.filters;
  const moreQs = new URLSearchParams();
  if (f.visitor) moreQs.set("visitor", f.visitor);
  if (f.size) moreQs.set("size", f.size);
  if (data.next) moreQs.set("cursor", data.next);
  const { shown, pending, loadingOlder } = usePendingActivity(f, data.next);
  return (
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
        <OlderLink
          to={`${base}/activity?${moreQs.toString()}`}
          pending={pending}
          loading={loadingOlder}
        />
      ) : null}
    </section>
  );
}
