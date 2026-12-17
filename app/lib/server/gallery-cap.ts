import { count, eq } from "drizzle-orm";
import { schema } from "../../db";
import { parseBaseDomains } from "./tenant-host";
import { forPlatform, forTenant } from "./tenant-db";

/** What a tenant uses of its allowance: galleries it has, and the cap set by the platform owner (null = none). */
export interface GalleryUsage {
  count: number;
  max: number | null;
}

type CapEnv = Pick<Env, "DB"> & Partial<Pick<Env, "TENANT_BASE_DOMAIN">>;

/** Caps exist in multi-tenant mode only (TENANT_BASE_DOMAIN set). */
export const capsApply = (env: CapEnv): boolean =>
  parseBaseDomains(env.TENANT_BASE_DOMAIN) !== null;

/**
 * The cap of `tenants.max_galleries`: a non-negative integer, or null (no cap,
 * unknown tenant, bad value). Caps exist in multi-tenant mode only
 * (TENANT_BASE_DOMAIN set): the legacy single-tenant site is tenant #1, which
 * has none, and reads nothing.
 */
export async function galleryCap(
  env: CapEnv,
  tenantId: string,
): Promise<number | null> {
  if (!capsApply(env)) return null;
  const row = await forPlatform(env)
    .prepare("SELECT max_galleries AS max FROM tenants WHERE id = ?1")
    .bind(tenantId)
    .first<{ max: number | null }>();
  const max = row?.max;
  return typeof max === "number" && Number.isInteger(max) && max >= 0
    ? max
    : null;
}

export async function galleryCount(
  env: CapEnv,
  tenantId: string,
): Promise<number> {
  const [row] = await forTenant(env, tenantId)
    .db.select({ n: count() })
    .from(schema.galleries)
    .where(eq(schema.galleries.tenantId, tenantId));
  return row?.n ?? 0;
}

export async function galleryUsage(
  env: CapEnv,
  tenantId: string,
): Promise<GalleryUsage> {
  const [max, n] = await Promise.all([
    galleryCap(env, tenantId),
    galleryCount(env, tenantId),
  ]);
  return { count: n, max };
}

/** Galleries still allowed: Infinity without a cap, never below 0. */
export const galleryRoom = (u: GalleryUsage): number =>
  u.max === null ? Infinity : Math.max(0, u.max - u.count);
