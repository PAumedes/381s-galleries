import { and, eq } from "drizzle-orm";
import { schema } from "../../../db";
import { forTenant } from "../tenant-db";
import { galleryOf, type RowRef } from "../admin-galleries/scope";
import { inTenant } from "../tenant-scope";

export async function loadGallery(env: Env, tenantId: string, ref: RowRef) {
  const [g] = await forTenant(env, tenantId)
    .db.select({
      id: schema.galleries.id,
      title: schema.galleries.title,
      slug: schema.galleries.slug,
    })
    .from(schema.galleries)
    .where(galleryOf(tenantId, ref));
  return g ?? null;
}

export async function photoMap(env: Env, tenantId: string, galleryId: string) {
  const ps = await forTenant(env, tenantId)
    .db.select({
      id: schema.photos.id,
      name: schema.photos.baseName,
      set: schema.photos.setName,
    })
    .from(schema.photos)
    .where(
      and(
        inTenant(schema.photos, tenantId),
        eq(schema.photos.galleryId, galleryId),
      ),
    );
  return new Map(ps.map((p) => [p.id, p]));
}
