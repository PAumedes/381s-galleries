/** The photo a public image request names, with its gallery and client PIN, inside the Host's tenant. */
import { and, eq } from "drizzle-orm";
import { photoVisible, schema } from "../../db";
import { accessSelect, clientOfGallery, withClientPin } from "./access";
import { forTenant } from "./tenant-db";
import { inTenant } from "./tenant-scope";

export async function loadVisiblePhoto(
  env: Env,
  tenantId: string,
  photoId: string,
) {
  const rows = await forTenant(env, tenantId)
    .db.select({ photo: schema.photos, ...accessSelect })
    .from(schema.photos)
    .innerJoin(
      schema.galleries,
      eq(schema.galleries.id, schema.photos.galleryId),
    )
    .leftJoin(schema.clients, clientOfGallery(tenantId))
    .where(
      and(
        inTenant(schema.photos, tenantId),
        inTenant(schema.galleries, tenantId),
        eq(schema.photos.id, photoId),
        photoVisible,
      ),
    )
    .limit(1);
  return rows[0] && { photo: rows[0].photo, gallery: withClientPin(rows[0]) };
}
