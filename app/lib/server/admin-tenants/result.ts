import type { GalleryActionResult } from "../admin-galleries/actions/shared";
import { fail as failBase } from "../admin-galleries/actions/shared";

/** Progress of a tenant delete: numbers only (never a key or an id of a row). */
export interface DeleteTotals {
  rows: number;
  objects: number;
  steps: number;
}

/** What a tenant-manager intent answers (the Feedback component reads the common part). */
export type TenantsActionResult = GalleryActionResult & {
  /** The tenant the answer is about, so its card shows it. */
  tenantId?: string;
  del?: { done: boolean; totals: DeleteTotals };
  /** A delete step that can make no progress: the page must stop posting it. */
  stuck?: boolean;
};

export const refuse = (
  intent: string,
  error: string,
  fieldErrors?: Record<string, string>,
  tenantId?: string,
): TenantsActionResult => ({
  ...failBase(intent, error, fieldErrors),
  ...(tenantId ? { tenantId } : {}),
});

export const accepted = (
  intent: string,
  message: string,
  tenantId?: string,
): TenantsActionResult => ({
  intent,
  ok: true,
  message,
  ...(tenantId ? { tenantId } : {}),
});

export const notFound = (): Response =>
  new Response("Not found", { status: 404 });
