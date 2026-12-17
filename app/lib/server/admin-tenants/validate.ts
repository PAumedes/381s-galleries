import { RESERVED_SUBDOMAINS } from "../../constants";
import { normalizeEmail } from "../tenant-admin";
import { asciiLower, classifyHost } from "../tenant-host";
import { validOrigin } from "../public-url";

/**
 * What the platform owner may type in the tenant manager (T7.8). Every parser
 * returns the value to STORE, or why the input is refused; none throws and none
 * reads the database (uniqueness is the database's: UNIQUE indexes).
 */
export type Parsed<T> = { ok: true; value: T } | { ok: false; reason: string };

const ok = <T>(value: T): Parsed<T> => ({ ok: true, value });
const refuse = (reason: string): Parsed<never> => ({ ok: false, reason });

/** One DNS label of 1-32 characters (the `tenants.subdomain` CHECK of migration 0028). */
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/;
/** Hyphens in positions 3-4 are the IDN form (`xn--`) and reserved for it (RFC 5891). */
const IDN_FORM = /^..--/;

/**
 * A tenant subdomain: ONE plain ASCII label, trimmed and lowercased (A-Z only,
 * never `toLowerCase`). A suffix (`acme.shots.ar`), a port, a dot, Unicode and
 * punycode are `invalid`; the words of RESERVED_SUBDOMAINS are `reserved`.
 */
export function parseSubdomain(raw: string): Parsed<string> {
  const label = asciiLower(raw.trim());
  if (!LABEL.test(label) || IDN_FORM.test(label)) return refuse("invalid");
  if (RESERVED_SUBDOMAINS.includes(label)) return refuse("reserved");
  return ok(label);
}

export interface HostContext {
  /** TENANT_BASE_DOMAIN entries: a name under one of them is a subdomain, never a custom host. */
  baseDomains: readonly string[];
  /** LEGACY_HOSTS (comma list): those hosts redirect before any tenant is looked up. */
  legacyHosts?: string;
  /** PUBLIC_ORIGIN: tenant #1's canonical origin; its host is never another tenant's. */
  publicOrigin?: string;
}

const HOST_CHARS = /^[a-z0-9.-]+$/;
const NUMERIC_LABEL = /^\d+$/;
const normHost = (h: string) => asciiLower(h.trim()).replace(/\.$/, "");

/**
 * `tenants.custom_host`: a bare host name, no scheme, port, path or trailing
 * dot; ASCII only (an IDN is given in its `xn--` form); at least two labels and
 * not an IP address; `https://<host>` must be a plain origin (the same rule
 * `canonicalOrigin` applies when it uses the host). Empty = none (`null`).
 * `inBase`: the host is the base domain or under it. `reserved`: LEGACY_HOSTS or the host of PUBLIC_ORIGIN.
 */
export function parseCustomHost(
  raw: string,
  ctx: HostContext,
): Parsed<string | null> {
  const host = asciiLower(raw.trim());
  if (host === "") return ok(null);
  if (!HOST_CHARS.test(host) || !host.includes(".")) return refuse("invalid");
  if (NUMERIC_LABEL.test(host.slice(host.lastIndexOf(".") + 1)))
    return refuse("invalid");
  const kind = classifyHost(host, ctx.baseDomains).kind;
  if (kind === "invalid") return refuse("invalid");
  if (kind !== "external") return refuse("inBase");
  if (validOrigin(`https://${host}`) !== `https://${host}`)
    return refuse("invalid");
  const legacy = (ctx.legacyHosts ?? "").split(",").map(normHost);
  const origin = validOrigin(ctx.publicOrigin);
  if (origin) legacy.push(normHost(new URL(origin).hostname));
  if (legacy.includes(host)) return refuse("reserved");
  return ok(host);
}

/** Largest cap accepted: nine digits, far above any real library, far below 2^53. */
const MAX_GALLERIES_PATTERN = /^(?:0|[1-9][0-9]{0,8})$/;

/** `tenants.max_galleries`: empty = no cap (`null`), else a canonical integer >= 0. */
export function parseMaxGalleries(raw: string): Parsed<number | null> {
  const v = raw.trim();
  if (v === "") return ok(null);
  return MAX_GALLERIES_PATTERN.test(v) ? ok(Number(v)) : refuse("invalid");
}

/** `local@host.tld`: one `@`, a dot in the host; folded as `normalizeEmail` does (T7.4). */
const ADDRESS = /^[^@]+@[^@.]+(?:\.[^@.]+)+$/;

export function parseAdminEmail(raw: string): Parsed<string> {
  const email = normalizeEmail(raw);
  return email !== null && ADDRESS.test(email) ? ok(email) : refuse("invalid");
}
