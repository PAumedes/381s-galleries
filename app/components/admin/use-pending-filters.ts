import { useNavigation } from "react-router";

import { parseListQuery, type ListQuery } from "../../lib/admin-gallery";

/**
 * The list's filters as the controls must show them: those of the navigation in
 * flight when it is loading this list with other filters, else `current` (the
 * ones of the rows on screen). `pending` is true only in the first case, so a
 * revalidation, leaving the list or reloading the same filters shows nothing;
 * a failed or interrupted load ends the navigation and with it the cue.
 */
export function usePendingFilters(current: ListQuery): {
  shown: ListQuery;
  pending: boolean;
} {
  const to = useNavigation().location;
  if (to?.pathname === "/admin") {
    const next = parseListQuery(new URLSearchParams(to.search));
    if (
      next.filter !== current.filter ||
      next.q !== current.q ||
      next.clientFilter !== current.clientFilter
    )
      return { shown: next, pending: true };
  }
  return { shown: current, pending: false };
}
