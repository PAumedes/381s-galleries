/**
 * Drive client gate shared by every warm path (open, publish, pending, cron).
 */
import { and, eq } from "drizzle-orm";
import { schema } from "../../db";
import { isAvailable } from "./access";
import type { DriveClient } from "./drive-types";
import { forTenant } from "./tenant-db";
import { inTenant } from "./tenant-scope";

const G = schema.galleries;

/**
 * Fail closed: a warm of tenant A never works on a gallery row of tenant B
 * (the row would carry B's settings, cursor and Drive files). Message without ids.
 */
export function assertGalleryOf(
  tenantId: string,
  g: { tenantId: string },
): void {
  if (g.tenantId !== tenantId)
    throw new Error("warm: gallery belongs to another tenant");
}

/** Thrown by the gated Drive client when the gallery stopped being warmable. */
export class GalleryGone extends Error {}

/**
 * One cheap select: is the gallery still published, unexpired and in the mode
 * the walk started in (it may have been unpublished or switched Entrega <->
 * Prueba mid-warm; a switched gallery must not get files of the old mode)?
 */
export async function stillAvailable(
  env: Env,
  tenantId: string,
  galleryId: string,
  proofing: boolean,
): Promise<boolean> {
  const [g] = await forTenant(env, tenantId)
    .db.select()
    .from(G)
    .where(and(inTenant(G, tenantId), eq(G.id, galleryId)));
  return isAvailable(g) && (g.mode === "proofing") === proofing;
}

/**
 * The Drive client a warm fills with: every fetch re-checks the gallery first
 * (one D1 select per real Drive call, none for files R2 already holds), so no
 * file of a stale mode is ever fetched and the D1 cost is bounded by the
 * Drive budget.
 */
export function gated(
  env: Env,
  tenantId: string,
  drive: DriveClient,
  galleryId: string,
  proofing: boolean,
): DriveClient {
  return {
    subrequests: () => drive.subrequests(),
    async streamFile(id, opts) {
      if (!(await stillAvailable(env, tenantId, galleryId, proofing)))
        throw new GalleryGone();
      return drive.streamFile(id, opts);
    },
  } as DriveClient;
}
