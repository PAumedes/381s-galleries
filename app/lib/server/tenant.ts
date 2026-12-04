import type { TenantLocale } from "../constants";

/** Tenant #1: the existing studio (fixed id, seeded by migration 0028). */
export const TENANT_1_ID = "00000000-0000-4000-8000-000000000001";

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
    name: env.STUDIO_NAME?.trim() || "381 Studios",
    timezone: env.TIMEZONE?.trim() || DEFAULT_TIMEZONE,
    locale: "es",
    maxGalleries: null,
    customHost: null,
  };
}
