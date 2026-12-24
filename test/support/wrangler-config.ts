import { RESERVED_SUBDOMAINS as RESERVED } from "../../app/lib/constants";

export type Route = {
  pattern: string;
  custom_domain?: boolean;
  /** Worker route on a zone (wildcards allowed), the multi-tenant `*.<base>/*`. */
  zone_name?: string;
};
export type HostConfig = {
  routes: Route[];
  vars: {
    PUBLIC_ORIGIN: string;
    LEGACY_HOSTS?: string;
    TENANT_BASE_DOMAIN?: string;
    OAUTH_CALLBACK_ORIGIN?: string;
    STUDIO_NAME: string;
    TIMEZONE?: string;
  };
};

/** Strip comments and trailing commas from JSONC, leaving strings untouched. */
export function stripJsonc(raw: string): string {
  let out = "";
  let i = 0;
  while (i < raw.length) {
    const c = raw[i];
    if (c === '"') {
      let j = i + 1;
      while (j < raw.length && raw[j] !== '"') j += raw[j] === "\\" ? 2 : 1;
      out += raw.slice(i, j + 1);
      i = j + 1;
    } else if (c === "/" && raw[i + 1] === "/") {
      while (i < raw.length && raw[i] !== "\n") i++;
    } else if (c === "/" && raw[i + 1] === "*") {
      const end = raw.indexOf("*/", i + 2);
      i = end < 0 ? raw.length : end + 2;
      out += " ";
    } else if (c === ",") {
      // trailing comma: next significant char (past whitespace/comments) closes
      let j = i + 1;
      for (;;) {
        while (j < raw.length && /\s/.test(raw[j])) j++;
        if (raw[j] === "/" && raw[j + 1] === "/") {
          while (j < raw.length && raw[j] !== "\n") j++;
        } else if (raw[j] === "/" && raw[j + 1] === "*") {
          const end = raw.indexOf("*/", j + 2);
          j = end < 0 ? raw.length : end + 2;
        } else break;
      }
      if (raw[j] !== "}" && raw[j] !== "]") out += c;
      i++;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

export const parseWrangler = (raw: string): HostConfig =>
  JSON.parse(stripJsonc(raw));

const normHost = (h: string) => h.trim().toLowerCase().replace(/\.$/, "");

export const legacyHostsOf = (c: HostConfig) =>
  (c.vars.LEGACY_HOSTS ?? "").split(",").map(normHost).filter(Boolean);

/** Same rule as the runtime (validPublicOrigin) plus "origin only". */
function canonicalHost(origin: unknown): string | null {
  if (typeof origin !== "string") return null;
  try {
    const u = new URL(origin.trim());
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
    if (u.protocol !== "https:" && !(local && u.protocol === "http:"))
      return null;
    if (u.username || u.password) return null;
    if (origin.trim() !== u.origin) return null; // no path / trailing slash
    return normHost(u.host);
  } catch {
    return null;
  }
}

/**
 * Routes that are not custom domains (T7.9): only with TENANT_BASE_DOMAIN, on
 * its zone and under it; the wildcard is required, and so is the callback
 * host's own route when OAUTH_CALLBACK_ORIGIN is under the base domain.
 */
/** TENANT_BASE_DOMAIN is a comma list: every entry, lowercase. */
const basesOf = (c: HostConfig) =>
  (c.vars.TENANT_BASE_DOMAIN ?? "")
    .split(",")
    .map((b) => b.trim().toLowerCase())
    .filter(Boolean);

function zoneRouteProblems(
  c: HostConfig,
  zoneRoutes: Route[],
  domains: string[],
): string[] {
  const bases = basesOf(c);
  if (zoneRoutes.length === 0 && bases.length === 0) return [];
  if (bases.length === 0) return ["zone routes need TENANT_BASE_DOMAIN"];
  const out: string[] = [];
  for (const r of zoneRoutes) {
    const host = normHost(r.pattern.replace(/\/\*$/, ""));
    // `b` itself is the platform apex (T7.12).
    const base = bases.find(
      (b) => host === b || host === `*.${b}` || host.endsWith(`.${b}`),
    );
    if (base === undefined)
      out.push(`zone route ${r.pattern} is not under TENANT_BASE_DOMAIN`);
    else if (r.zone_name !== base)
      out.push(`zone route ${r.pattern} needs zone_name ${base}`);
  }
  const has = (pattern: string) =>
    zoneRoutes.some((r) => r.pattern === pattern);
  for (const base of bases)
    if (!has(`*.${base}/*`)) out.push(`no route for *.${base}/*`);
  const cb = canonicalHost(c.vars.OAUTH_CALLBACK_ORIGIN);
  if (
    cb !== null &&
    bases.some((b) => cb.endsWith(`.${b}`)) &&
    !has(`${cb}/*`) &&
    !domains.includes(cb)
  )
    out.push(`no route for ${cb}/*`);
  return out;
}

/**
 * Structural problems of a wrangler host config (owner- and fork-agnostic).
 * `extraCustomDomains`: the custom-domain routes expected besides the canonical
 * and legacy hosts (a tenant's own host, e.g. tenant #1's old address); any
 * other custom-domain route is a problem.
 */
export function hostConfigProblems(
  c: HostConfig,
  extraCustomDomains: readonly string[] = [],
): string[] {
  const out: string[] = [];
  const canon = canonicalHost(c.vars.PUBLIC_ORIGIN);
  if (canon === null)
    out.push(
      "PUBLIC_ORIGIN must be an https origin without path (e.g. https://host)",
    );
  const legacy = legacyHostsOf(c);
  const domains = c.routes
    .filter((r) => r.custom_domain === true)
    .map((r) => normHost(r.pattern));
  const zoneRoutes = c.routes.filter((r) => r.custom_domain !== true);
  out.push(...zoneRouteProblems(c, zoneRoutes, domains));
  // Under TENANT_BASE_DOMAIN the wildcard zone route serves the host (only
  // this check is relaxed; the custom-domain routes below stay exact).
  const bases = basesOf(c);
  const base =
    canon === null ? undefined : bases.find((b) => canon.endsWith(`.${b}`));
  const underBase = base !== undefined;
  const wildcard = zoneRoutes.some((r) => r.pattern === `*.${base}/*`);
  if (canon !== null && !(underBase ? wildcard : domains.includes(canon)))
    out.push("no route for the PUBLIC_ORIGIN host");
  if (canon !== null && underBase) {
    // A tenant host: never the OAuth callback host or a reserved subdomain.
    const label = canon.slice(0, -(base.length + 1));
    const callback = canonicalHost(c.vars.OAUTH_CALLBACK_ORIGIN);
    if (canon === callback || label.includes(".") || RESERVED.includes(label))
      out.push("PUBLIC_ORIGIN is not a tenant host under TENANT_BASE_DOMAIN");
  }
  const seen = new Set<string>();
  for (const h of legacy) {
    if (seen.has(h)) out.push(`duplicate legacy host: ${h}`);
    seen.add(h);
    if (h === canon) out.push(`legacy host equals canonical: ${h}`);
    if (!/^[a-z0-9.-]+$/.test(h) || h.includes("/"))
      out.push(`legacy host is not a hostname: ${h}`);
    if (!domains.includes(h)) out.push(`no route for legacy host ${h}`);
  }
  const expected = new Set([
    ...(canon !== null && !underBase ? [canon] : []),
    ...legacy,
    ...extraCustomDomains.map(normHost),
  ]);
  for (const d of domains)
    if (!expected.has(d)) out.push(`unexpected custom-domain route: ${d}`);
  if (domains.length !== new Set(domains).size)
    out.push("duplicate custom-domain route");
  if (typeof c.vars.STUDIO_NAME !== "string" || !c.vars.STUDIO_NAME.trim())
    out.push("STUDIO_NAME must be a non-empty string");
  return out;
}
