import { DEFAULT_STUDIO_NAME } from "../default-studio-name";
import { TENANT_1_ID, type TenantLocale } from "../constants";

/** Tenant #1: the existing studio (fixed id, seeded by migration 0028; defined in constants.ts). */
export { TENANT_1_ID };

/** What the rest of the app may know about the tenant of a request. */
export interface Tenant {
  id: string;
  subdomain: string;
  name: string;
  timezone: string;
  locale: TenantLocale;
  maxGalleries: number | null;
  customHost: string | null;
}

/**
 * A tenant as callers hold it: the full row of the request (routes pass
 * `context.get(tenantContext)`) or just its id (no `tenants` fallback known).
 */
export type TenantRef = string | (Partial<Tenant> & { id: string });

/** What is known of the tenant row (nothing, for a bare id). */
export const tenantRowOf = (t: TenantRef): Partial<Tenant> =>
  typeof t === "string" ? {} : t;

export const tenantIdOf = (t: TenantRef): string =>
  typeof t === "string" ? t : t.id;

const DEFAULT_TIMEZONE = "America/Argentina/Buenos_Aires";
const DEFAULT_SUBDOMAIN = "studio";

/**
 * Legacy single-tenant mode (TENANT_BASE_DOMAIN unset): the one studio, built
 * from the env defaults with no D1 query. Only public config is read, never a
 * secret.
 */
export function legacyTenant(env: {
  STUDIO_NAME?: string;
  TIMEZONE?: string;
}): Tenant {
  return {
    id: TENANT_1_ID,
    subdomain: DEFAULT_SUBDOMAIN,
    name: env.STUDIO_NAME?.trim() || DEFAULT_STUDIO_NAME,
    timezone: env.TIMEZONE?.trim() || DEFAULT_TIMEZONE,
    locale: "es",
    maxGalleries: null,
    customHost: null,
  };
}

/**
 * Does a signed token's `t` claim belong to the request's tenant? Tokens minted
 * from T7.2e on name their tenant; one minted before (no `t`) can only come
 * from tenant #1, the only tenant that existed then, so it is accepted there
 * and nowhere else. A missing tenant on the request never matches.
 */
/** A usable tenant id: a non-blank string. Minters of tenant-bound tokens refuse anything else. */
export function assertTenantId(tenantId: unknown): asserts tenantId is string {
  if (typeof tenantId !== "string" || tenantId.trim() === "")
    throw new Error("a tenant id is required");
}

export function boundToTenant(claimed: unknown, tenantId: string): boolean {
  if (typeof tenantId !== "string" || tenantId === "") return false;
  return claimed === undefined
    ? tenantId === TENANT_1_ID
    : claimed === tenantId;
}
