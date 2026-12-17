import { TENANT_1_ID } from "../../constants";
import { canonicalOrigin } from "../public-url";
import { SETTINGS_KEYS } from "../settings";
import { forPlatform } from "../tenant-db";

/** What the owner's list shows of one tenant. No Drive id, token, R2 key or photo data. */
export interface TenantListItem {
  id: string;
  name: string;
  subdomain: string;
  customHost: string | null;
  /** Host of the tenant's canonical public origin (custom host, else subdomain.base). */
  host: string | null;
  /** ALL galleries, archived ones included: what the cap counts. */
  galleries: number;
  maxGalleries: number | null;
  /** A Google refresh token is stored (not its value). */
  connected: boolean;
  admins: number;
  owner: boolean;
}

/** More than this many tenants is a different product; the list is bounded anyway. */
const LIST_MAX = 500;

interface Row {
  id: string;
  name: string;
  subdomain: string;
  custom_host: string | null;
  max_galleries: number | null;
  galleries: number;
  connected: number;
  admins: number;
}

/**
 * Every tenant with its usage, in ONE query. Platform-level read: it must see
 * every tenant, so it goes through `forPlatform` with `crossTenantRead` for
 * exactly the two tenant tables it counts (`galleries`, `settings`: the
 * existence of the refresh-token key, never its value). Read only.
 */
export async function listTenants(
  env: Pick<Env, "DB" | "PUBLIC_ORIGIN" | "TENANT_BASE_DOMAIN">,
): Promise<TenantListItem[]> {
  const { results } = await forPlatform(env, {
    crossTenantRead: ["galleries", "settings"],
  })
    .prepare(
      `SELECT t.id, t.name, t.subdomain, t.custom_host, t.max_galleries,
        (SELECT COUNT(*) FROM galleries g WHERE g.tenant_id = t.id) AS galleries,
        EXISTS(SELECT 1 FROM settings s WHERE s.tenant_id = t.id AND s.key = ?1) AS connected,
        (SELECT COUNT(*) FROM tenant_admins a WHERE a.tenant_id = t.id) AS admins
       FROM tenants t ORDER BY t.created_at, t.id LIMIT ?2`,
    )
    .bind(SETTINGS_KEYS.googleRefreshToken, LIST_MAX)
    .all<Row>();
  return results.map((r) => {
    const origin = canonicalOrigin(env, {
      id: r.id,
      subdomain: r.subdomain,
      customHost: r.custom_host,
    });
    return {
      id: r.id,
      name: r.name,
      subdomain: r.subdomain,
      customHost: r.custom_host,
      host: origin ? new URL(origin).host : null,
      galleries: r.galleries,
      maxGalleries: r.max_galleries,
      connected: r.connected === 1,
      admins: r.admins,
      owner: r.id === TENANT_1_ID,
    };
  });
}
