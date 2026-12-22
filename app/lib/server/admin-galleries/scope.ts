import { and, eq } from "drizzle-orm";
import { schema } from "../../../db";
import { inTenant, slugIs, type RowRef } from "../tenant-scope";

export { inTenant, type RowRef };

/**
 * Tenant scoping of the galleries admin (T7.2b): every statement on a tenant
 * table carries `tenant_id = ?` explicitly, so an id from another tenant is
 * a missing id. `inTenant` lives in `tenant-scope.ts` (shared with the public path).
 */
/** The client `id` of tenant `tenantId` (and nothing of another tenant). */
export const clientOf = (tenantId: string, id: string) =>
  and(inTenant(schema.clients, tenantId), eq(schema.clients.id, id));

/** One gallery of tenant `tenantId` (and nothing of another tenant). */
export const galleryOf = (tenantId: string, ref: RowRef) =>
  and(
    inTenant(schema.galleries, tenantId),
    typeof ref === "string"
      ? eq(schema.galleries.id, ref)
      : slugIs(schema.galleries.slug, ref.slug),
  );
