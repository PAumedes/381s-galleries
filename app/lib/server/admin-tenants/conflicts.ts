import { parseBaseDomains } from "../tenant-host";
import { forPlatform } from "../tenant-db";

export interface HostClaim {
  /** Tenant to leave out (the one being edited). */
  exceptId?: string;
  subdomain: string;
  customHost: string | null;
}

/**
 * Which of the wanted names another tenant already holds. A subdomain clashes
 * with another tenant's subdomain AND with another tenant's custom host that
 * equals `<subdomain>.<base>` for any base domain (the host would otherwise
 * resolve to the other tenant). One query; the UNIQUE indexes stay the final
 * word for a race (`isUniqueViolation`).
 */
export async function findConflicts(
  env: Pick<Env, "DB" | "TENANT_BASE_DOMAIN">,
  claim: HostClaim,
): Promise<{ subdomain: boolean; customHost: boolean }> {
  const bases = parseBaseDomains(env.TENANT_BASE_DOMAIN) ?? [];
  const hosts = bases.map((b) => `${claim.subdomain}.${b}`);
  const marks = hosts.map((_, i) => `?${i + 4}`).join(", ");
  const { results } = await forPlatform(env)
    .prepare(
      `SELECT subdomain, custom_host FROM tenants
       WHERE id <> ?1 AND (subdomain = ?2 OR custom_host = ?3${hosts.length ? ` OR custom_host IN (${marks})` : ""})`,
    )
    .bind(claim.exceptId ?? "", claim.subdomain, claim.customHost, ...hosts)
    .all<{ subdomain: string; custom_host: string | null }>();
  return {
    subdomain: results.some(
      (r) =>
        r.subdomain === claim.subdomain ||
        (r.custom_host !== null && hosts.includes(r.custom_host)),
    ),
    customHost: results.some(
      (r) => claim.customHost !== null && r.custom_host === claim.customHost,
    ),
  };
}

/** A UNIQUE index refused the write (two owners saving the same name at once). */
export const isUniqueViolation = (err: unknown): boolean =>
  err instanceof Error && /UNIQUE constraint failed/i.test(err.message);
