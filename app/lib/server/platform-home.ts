import { parseSubdomain } from "./admin-tenants/validate";
import { serveLogo, storedLogoVersion } from "./logo";
import { secureBareResponse } from "./security-headers";
import { SETTINGS_KEYS } from "./settings";
import { studioNameFrom } from "./tenant-brand";
import { forPlatform } from "./tenant-db";
import { genericNotFound } from "./tenant-gate";

/**
 * The public homepage of the platform apex (T7.12): the studios that opted in
 * (`home_listed` = "1"), and their logos. These are the only two cross-tenant
 * reads of this page; they expose name, subdomain and logo, nothing else.
 */
export interface ListedStudio {
  name: string;
  url: string;
  logo: string | null;
}

/** Most studios the page reads (one query, bounded result). */
export const HOME_STUDIOS_MAX = 200;
const LOGO_PATH = "/brand/studio-logo/";

export const studioOfLogoPath = (pathname: string): string | null => {
  if (!pathname.startsWith(LOGO_PATH)) return null;
  const rest = pathname.slice(LOGO_PATH.length);
  return rest === "" || rest.includes("/") ? null : rest;
};

/**
 * THE rule of who is listed, shared by the page and the logos (`?1` = the
 * setting's key). CROSS JOIN fixes the order: tenants first, then each one's
 * row by primary key. Filtering `settings` by key alone would read every row of
 * every studio on an anonymous, uncached page.
 */
const LISTED_STUDIOS = `tenants t CROSS JOIN settings h
  ON h.tenant_id = t.id AND h.key = ?1 AND h.value = '1'`;

const platformSettings = (env: Env) =>
  forPlatform(env, { crossTenantRead: ["settings"] });

interface Row {
  id: string;
  subdomain: string;
  name: string;
  studio_name: string | null;
  logo: string | null;
}

/** ONE query, one row per listed studio with what its card needs. */
export async function listedStudios(
  env: Env,
  base: string,
): Promise<ListedStudio[]> {
  const { results } = await platformSettings(env)
    .prepare(
      `SELECT t.id, t.subdomain, t.name, n.value AS studio_name, l.value AS logo
         FROM ${LISTED_STUDIOS}
         LEFT JOIN settings n ON n.tenant_id = t.id AND n.key = ?2
         LEFT JOIN settings l ON l.tenant_id = t.id AND l.key = ?3
        LIMIT ?4`,
    )
    .bind(
      SETTINGS_KEYS.homeListed,
      SETTINGS_KEYS.studioName,
      SETTINGS_KEYS.logoOnLight,
      HOME_STUDIOS_MAX,
    )
    .all<Row>();
  const collator = new Intl.Collator("es", { sensitivity: "base" });
  return results
    .map((row) => {
      const v = storedLogoVersion(row.logo ?? undefined);
      return {
        name: studioNameFrom(env, row, row.studio_name ?? undefined),
        url: `https://${row.subdomain}.${base}`,
        logo: v && `${LOGO_PATH}${row.subdomain}?v=${v}`,
      };
    })
    .sort(
      (a, b) =>
        collator.compare(a.name, b.name) || collator.compare(a.url, b.url),
    );
}

/** The logo of a LISTED studio; anything else is the generic 404. */
export async function serveStudioLogo(
  request: Request,
  env: Env,
  subdomain: string,
): Promise<Response> {
  const label = parseSubdomain(subdomain);
  // Only the exact stored form reaches the database.
  if (!label.ok || label.value !== subdomain) return genericNotFound();
  const studio = await platformSettings(env)
    .prepare(`SELECT t.id FROM ${LISTED_STUDIOS} WHERE t.subdomain = ?2`)
    .bind(SETTINGS_KEYS.homeListed, subdomain)
    .first<{ id: string }>();
  if (!studio) return genericNotFound();
  const res = await serveLogo(request, "on-light", env, studio.id, {
    briefly: true,
  });
  return res.ok ? secureBareResponse(res) : genericNotFound();
}
