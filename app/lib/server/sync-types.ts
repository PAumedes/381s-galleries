import type { schema } from "../../db";
import type { TenantDb } from "./tenant-db";
import type { DriveClient } from "./drive-types";
import type { Guard } from "./sync-scan";

/** A photo/folder must be missing for longer than this before it is deleted/archived. */
export const SYNC_DELETE_GRACE_MS = 60 * 60_000;

export interface SyncResult {
  skipped?: "unchanged" | "locked" | "no_root" | "empty_root";
  galleries: { created: number; updated: number; archived: number };
  photos: { added: number; updated: number; removed: number };
  issues: number;
  subrequests: number;
  /**
   * Albums skipped because their Drive folder is already bound to a gallery of
   * ANOTHER tenant (`galleries.drive_folder_id` is globally unique). Absent
   * when there were none; carries no id, name or owner.
   */
  conflicts?: number;
  /** New albums not created because the tenant is at its gallery cap (T7.7); absent when none. */
  capped?: number;
}

export type SyncEnv = Pick<Env, "DB" | "CACHE" | "DRIVE_MODE"> &
  Partial<Pick<Env, "TENANT_BASE_DOMAIN">>;

export type Db = TenantDb["db"];
export type Row = typeof schema.photos.$inferSelect;
export type GalleryRow = typeof schema.galleries.$inferSelect;
export type BatchItem = Parameters<Db["batch"]>[0][number];

export type Op = (n?: number) => void;

/** What every phase of one sync run needs (Introduce Parameter Object). */
export interface SyncRun {
  env: SyncEnv;
  /** The tenant this run syncs: the lock, token, rows, tombstones and tokens it touches are all its own. */
  tenantId: string;
  db: Db;
  drive: DriveClient;
  guard: Guard;
  op: Op;
  now: Date;
  /** The invocation's D1 allowance when the run shares it (cron tick); `flushBatches` stops before a batch that would pass it. */
  d1?: { used(): number; budget: number };
}
