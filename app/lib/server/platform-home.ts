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
 * THE rule of who is listed, shared by the page and the logos: the ids of the
 * studios that opted in (`?1` = the setting's key).
 */
const LISTED_IDS =
  "SELECT tenant_id FROM settings WHERE key = ?1 AND value = '1'";

const platformSettings = (env: Env) =>
  forPlatform(env, { crossTenantRead: ["settings"] });

interface Row {
  id: string;
  subdomain: string;
  name: string;
  key: string;
  value: string;
}

/** ONE query: every listed studio with the settings its card needs. */
export async function listedStudios(
  env: Env,
  base: string,
): Promise<ListedStudio[]> {
  const { results } = await platformSettings(env)
    .prepare(
      `SELECT t.id, t.subdomain, t.name, s.key, s.value
         FROM tenants t JOIN settings s ON s.tenant_id = t.id
        WHERE s.key IN (?1, ?2, ?3) AND t.id IN
          (${LISTED_IDS} LIMIT ?4)`,
    )
    .bind(
      SETTINGS_KEYS.homeListed,
      SETTINGS_KEYS.studioName,
      SETTINGS_KEYS.logoOnLight,
      HOME_STUDIOS_MAX,
    )
    .all<Row>();
  const studios = new Map<string, { row: Row; set: Map<string, string> }>();
  for (const row of results) {
    const s = studios.get(row.id) ?? { row, set: new Map<string, string>() };
    s.set.set(row.key, row.value);
    studios.set(row.id, s);
  }
  const collator = new Intl.Collator("es", { sensitivity: "base" });
  return [...studios.values()]
    .map(({ row, set }) => {
      const v = storedLogoVersion(set.get(SETTINGS_KEYS.logoOnLight));
      return {
        name: studioNameFrom(env, row, set.get(SETTINGS_KEYS.studioName)),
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
    .prepare(
      `SELECT id FROM tenants WHERE subdomain = ?2 AND id IN (${LISTED_IDS})`,
    )
    .bind(SETTINGS_KEYS.homeListed, subdomain)
    .first<{ id: string }>();
  if (!studio) return genericNotFound();
  const res = await serveLogo(request, "on-light", env, studio.id, {
    briefly: true,
  });
  return res.ok ? secureBareResponse(res) : genericNotFound();
}
