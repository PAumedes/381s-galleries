import { useLocation, useNavigation } from "react-router";

import type { ActivityViewData } from "./types";

type Filters = ActivityViewData["filters"];

/** The activity query of a URL: both filters and the page cursor. */
function readQuery(search: string) {
  const q = new URLSearchParams(search);
  return {
    visitor: q.get("visitor") ?? "",
    size: q.get("size") ?? "",
    cursor: q.get("cursor") ?? "",
  };
}

/** The route also matches with a trailing slash, which its links drop. */
function samePage(a: string, b: string): boolean {
  const bare = (path: string) => path.replace(/\/+$/, "");
  return bare(a) === bare(b);
}

/**
 * The activity page while a navigation loads it with another query: `shown` is
 * what the filter controls must say, `loadingOlder` that the older-downloads
 * page is the one on its way. A revalidation, the same query or leaving the
 * page shows nothing; a failed load ends the navigation and with it the cue.
 */
export function usePendingActivity(current: Filters, next: string | null) {
  const here = useLocation();
  const to = useNavigation().location;
  if (to && samePage(to.pathname, here.pathname)) {
    const from = readQuery(here.search);
    const { visitor, size, cursor } = readQuery(to.search);
    const sameFilters = visitor === from.visitor && size === from.size;
    if (!sameFilters || cursor !== from.cursor)
      return {
        shown: { visitor, size } as Filters,
        pending: true,
        loadingOlder: sameFilters && cursor === next,
      };
  }
  return { shown: current, pending: false, loadingOlder: false };
}
