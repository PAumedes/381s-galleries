import type { HomeListing } from "../../../lib/server/admin-setup/home-listing";
import type { SweepState } from "../../../lib/server/orphan-sweep-action";
import type { ZoneGroup } from "../../../lib/server/timezone-options";
import type { LegacyState } from "../../../lib/server/r2-legacy-action";

export interface SetupViewData {
  connected: boolean;
  mock: boolean;
  rootName: string | null;
  studioName: string;
  /** Platform homepage opt-in; absent in single-tenant mode. */
  homeListing?: HomeListing;
  /** IANA zone the tenant's dates use (setup form). */
  timezone: string;
  /** Options of the zone <select>, labelled by the server. */
  timezoneGroups: ZoneGroup[];
  lastSyncAt: string | null;
  /** Tenant #1 only: the copy / delete-legacy steps of the R2 key move (T7.3) apply. */
  legacyKeys?: boolean;
  /** Photos whose R2 cache is warm vs visible photos. */
  cacheWarm?: { warmed: number; total: number };
  /** Versions of the uploaded logos (null = bundled). */
  logo?: { onLight: string | null; onDark: string | null };
  lastError: { at: string; message: string } | null;
  /** Galleries used and the cap set by the platform owner (null = none); read-only here. */
  galleryUsage?: { count: number; max: number | null };
  /** New Drive folders the last sync left out because the cap was reached. */
  capped?: number;
  /** Albums the last finished sync could not add (folder bound to another account); 0 = none. */
  conflicts?: number;
  /** Deleted galleries' Drive folders that sync skips (only id + date are kept). */
  ignoredFolders?: { handle: string; deletedAt: string }[];
}

export interface SetupActionData {
  intent: string;
  ok: boolean;
  error?: string;
  message?: string;
  result?: {
    skipped?: string;
    galleries: { created: number; updated: number; archived: number };
    photos: { added: number; updated: number; removed: number };
    issues: number;
    /** Albums skipped because their folder is bound to another account. */
    conflicts?: number;
  };
  /** Orphan cache sweep progress (T6.59): numbers only. */
  sweep?: SweepState;
  /** Copy / delete-legacy progress (T7.3): numbers only. */
  legacy?: LegacyState;
}
