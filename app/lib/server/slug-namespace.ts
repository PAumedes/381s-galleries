import { getDb, schema } from "../../db";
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
 * `slugInUse` inside ONE tenant (T7.2b): the namespace is per tenant (the same
 * slug may exist in two tenants), one query on the tenant-leading slug indexes.
 * T7.2c moves the remaining callers (clients) here and deletes `slugInUse`.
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

export async function slugInUse(
  env: Env,
  slug: string,
  self: SlugSelf = {},
): Promise<boolean> {
  // One query (the admin save path is D1-budgeted).
  const { results } = await env.DB.prepare(
    `SELECT 'g' AS kind, id FROM galleries WHERE slug = ?1 COLLATE NOCASE
     UNION ALL SELECT 'c' AS kind, id FROM clients WHERE slug = ?1 COLLATE NOCASE`,
  )
    .bind(slug)
    .all<NamespaceRow>();
  return collides(results, self);
}

/** Every client slug, lower-cased (one query). */
export async function clientSlugs(env: Env): Promise<string[]> {
  const rows = await getDb(env)
    .select({ slug: schema.clients.slug })
    .from(schema.clients);
  return rows.map((r) => r.slug.toLowerCase());
}

/** Every slug in use (lower-cased), for generating a unique one. */
export async function allSlugs(env: Env): Promise<Set<string>> {
  const g = await getDb(env)
    .select({ slug: schema.galleries.slug })
    .from(schema.galleries);
  return new Set([
    ...g.map((r) => r.slug.toLowerCase()),
    ...(await clientSlugs(env)),
  ]);
}
