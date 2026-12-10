import { and, eq } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";
import { schema } from "../../../db";

/**
 * Tenant scoping of the galleries admin (T7.2b): every statement on a tenant
 * table carries `tenant_id = ?` explicitly, so an id from another tenant is
 * a missing id. One definition of the two filters used everywhere here.
 */
export const inTenant = (table: { tenantId: SQLiteColumn }, tenantId: string) =>
  eq(table.tenantId, tenantId);

/** The client `id` of tenant `tenantId` (and nothing of another tenant). */
export const clientOf = (tenantId: string, id: string) =>
  and(inTenant(schema.clients, tenantId), eq(schema.clients.id, id));

/** The gallery `id` of tenant `tenantId` (and nothing of another tenant). */
export const galleryOf = (tenantId: string, id: string) =>
  and(inTenant(schema.galleries, tenantId), eq(schema.galleries.id, id));
