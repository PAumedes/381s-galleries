import { eq, sql } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";

/**
 * `tenant_id = ?` of a tenant table, named explicitly in every statement that
 * reads, updates or deletes tenant data (T7.2b..). One definition, shared by
 * the admin and the public paths.
 */
export const inTenant = (table: { tenantId: SQLiteColumn }, tenantId: string) =>
  eq(table.tenantId, tenantId);

/**
 * How a page names one row: its id, or the slug in its admin address (matched
 * case-insensitively, inside the tenant).
 */
export type RowRef = string | { slug: string };

export const slugIs = (column: SQLiteColumn, slug: string) =>
  sql`${column} = ${slug} COLLATE NOCASE`;
