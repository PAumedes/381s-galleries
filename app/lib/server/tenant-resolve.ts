import { classifyHost, parseBaseDomains } from "./tenant-host";
import { forPlatform } from "./tenant-db";
import { legacyTenant, type Tenant } from "./tenant";

export type TenantResolution =
  { tenant: Tenant } | "unknown" | "reserved" | "apex";

/** Found tenants are cached this long per isolate (a changed row shows up within it). */
export const POSITIVE_TTL_MS = 60_000;
/** Misses are cached much shorter: a new tenant appears quickly. */
export const NEGATIVE_TTL_MS = 10_000;
/** Bounded memory: random Hosts can fill the negative cache, never the positive one. */
export const POSITIVE_CACHE_MAX = 64;
export const NEGATIVE_CACHE_MAX = 512;

interface Entry {
  tenant: Tenant | null;
  expires: number;
}
const positive = new Map<string, Entry>();
const negative = new Map<string, Entry>();

export function clearTenantCache(): void {
  positive.clear();
  negative.clear();
}

function cached(key: string, now: number): Entry | null {
  for (const m of [positive, negative]) {
    const e = m.get(key);
    if (!e) continue;
    if (e.expires > now) return e;
    m.delete(key);
  }
  return null;
}

function remember(key: string, tenant: Tenant | null, now: number): void {
  const [map, max, ttl] = tenant
    ? ([positive, POSITIVE_CACHE_MAX, POSITIVE_TTL_MS] as const)
    : ([negative, NEGATIVE_CACHE_MAX, NEGATIVE_TTL_MS] as const);
  map.delete(key);
  // Map keeps insertion order: the first key is the oldest.
  while (map.size >= max) map.delete(map.keys().next().value as string);
  map.set(key, { tenant, expires: now + ttl });
}

interface Row {
  id: string;
  subdomain: string;
  name: string;
  timezone: string;
  locale: "es" | "en";
  max_galleries: number | null;
  custom_host: string | null;
}

/** One D1 query (TENANT_LOOKUP_D1_QUERIES), by subdomain or by custom host. */
async function lookup(
  env: Env,
  by: "subdomain" | "custom_host",
  value: string,
): Promise<Tenant | null> {
  // `by` is one of two literals, never user input.
  const row = await forPlatform(env)
    .prepare(
      `SELECT id, subdomain, name, timezone, locale, max_galleries, custom_host FROM tenants WHERE ${by} = ?`,
    )
    .bind(value)
    .first<Row>();
  if (!row) return null;
  return {
    id: row.id,
    subdomain: row.subdomain,
    name: row.name,
    timezone: row.timezone,
    locale: row.locale,
    maxGalleries: row.max_galleries,
    customHost: row.custom_host,
  };
}

/**
 * Host -> tenant. TENANT_BASE_DOMAIN unset = legacy single-tenant mode: every
 * host is tenant #1 and no query is made. `rawHost` is the request URL's host
 * only (never a forwarded header). At most TENANT_LOOKUP_D1_QUERIES query per
 * call, none on a cache hit or for a host that is malformed, apex or reserved.
 */
export async function resolveTenant(
  env: Env,
  rawHost: string,
  now: number = Date.now(),
): Promise<TenantResolution> {
  const bases = parseBaseDomains(env.TENANT_BASE_DOMAIN);
  if (bases === null) return { tenant: legacyTenant(env) };
  // Set but with no valid base domain: fail closed, not even custom hosts.
  if (bases.length === 0) return "unknown";
  const c = classifyHost(rawHost, bases);
  switch (c.kind) {
    case "apex":
    case "reserved":
      return c.kind;
    case "invalid":
    case "deep":
      return "unknown";
    case "label":
    case "external": {
      const by = c.kind === "label" ? "subdomain" : "custom_host";
      const value = c.kind === "label" ? c.label : c.host;
      const key = `${by}:${value}`;
      const hit = cached(key, now);
      if (hit) return hit.tenant ? { tenant: hit.tenant } : "unknown";
      const tenant = await lookup(env, by, value);
      remember(key, tenant, now);
      return tenant ? { tenant } : "unknown";
    }
  }
}
