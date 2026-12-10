import { schema } from "../../db";
import { inTenant } from "./admin-galleries/scope";
import { forTenant } from "./tenant-db";

/**
 * Gallery slugs and client slugs share ONE URL namespace (`/<slug>`), compared
 * case-insensitively. The app checks it here (both directions) for a friendly
 * error; the SQL triggers of migration 0020 catch the races.
 */
export const SLUG_TAKEN_TRIGGER_MESSAGE = "slug_taken";

type NamespaceRow = { kind: "g" | "c"; id: string };
type SlugSelf = { galleryId?: string; clientId?: string };

/** `self`: the row being edited, which does not collide with itself. */
const collides = (rows: NamespaceRow[], self: SlugSelf) =>
  rows.some((r) => r.id !== (r.kind === "g" ? self.galleryId : self.clientId));

/**
 * Is `slug` taken inside ONE tenant (T7.2c)? The namespace is per tenant (the
 * same slug may exist in two tenants); one query on the tenant-leading slug
 * indexes.
 */
export async function slugInUseInTenant(
  env: Env,
  tenantId: string,
  slug: string,
  self: SlugSelf = {},
): Promise<boolean> {
  const { results } = await forTenant(env, tenantId)
    .prepare(
      `SELECT 'g' AS kind, id FROM galleries WHERE tenant_id = ?2 AND slug = ?1 COLLATE NOCASE
     UNION ALL SELECT 'c' AS kind, id FROM clients WHERE tenant_id = ?2 AND slug = ?1 COLLATE NOCASE`,
    )
    .bind(slug, tenantId)
    .all<NamespaceRow>();
  return collides(results, self);
}

/** Every client slug of the tenant, lower-cased (one query). */
export async function clientSlugs(
  env: Env,
  tenantId: string,
): Promise<string[]> {
  const rows = await forTenant(env, tenantId)
    .db.select({ slug: schema.clients.slug })
    .from(schema.clients)
    .where(inTenant(schema.clients, tenantId));
  return rows.map((r) => r.slug.toLowerCase());
}

/** Every slug in use in the tenant (lower-cased), for generating a unique one. */
export async function allSlugs(
  env: Env,
  tenantId: string,
): Promise<Set<string>> {
  const g = await forTenant(env, tenantId)
    .db.select({ slug: schema.galleries.slug })
    .from(schema.galleries)
    .where(inTenant(schema.galleries, tenantId));
  return new Set([
    ...g.map((r) => r.slug.toLowerCase()),
    ...(await clientSlugs(env, tenantId)),
  ]);
}
