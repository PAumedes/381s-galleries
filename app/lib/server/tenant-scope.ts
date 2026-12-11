import { eq } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";

/**
 * `tenant_id = ?` of a tenant table, named explicitly in every statement that
 * reads, updates or deletes tenant data (T7.2b..). One definition, shared by
 * the admin and the public paths.
 */
export const inTenant = (table: { tenantId: SQLiteColumn }, tenantId: string) =>
  eq(table.tenantId, tenantId);
