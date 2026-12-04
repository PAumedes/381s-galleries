import { RESERVED_SLUGS } from "./slug";

/**
 * Subdomains that never map to a tenant: platform names plus the
 * path-like names already reserved as gallery slugs that make sense as a host
 * (RESERVED_SLUGS also has file names such as `robots.txt`, which are not
 * valid labels anyway).
 */
export const RESERVED_SUBDOMAINS: readonly string[] = [
  "www",
  "admin",
  "api",
  "app",
  "mail",
  "static",
  ...RESERVED_SLUGS.filter((s) => ["img", "dl", "assets", "brand"].includes(s)),
];

export type HostClass =
  | { kind: "invalid" }
  | { kind: "apex" }
  | { kind: "reserved" }
  | { kind: "label"; label: string }
  | { kind: "deep" }
  | { kind: "external"; host: string };

const MAX_HOST = 253;
const MAX_LABEL = 63;
/** Longest raw input looked at: a host plus ":65535". Longer is invalid without scanning. */
const MAX_RAW = MAX_HOST + 6;
const LABEL = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;
const PORT = /:(\d{1,5})$/;

/** ASCII-only lowercase: `toLowerCase` would fold U+212A (Kelvin) into "k". */
const asciiLower = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());

/** A well-formed DNS name (ASCII, no trailing dot, labels 1-63): lowercase form or null. */
function cleanHostname(h: string): string | null {
  if (h.length === 0 || h.length > MAX_HOST) return null;
  const labels = h.split(".");
  return labels.every((l) => l.length <= MAX_LABEL && LABEL.test(l)) ? h : null;
}

/**
 * TENANT_BASE_DOMAIN: comma-separated base domains. `null` = unset/blank =
 * legacy single-tenant mode. Set but without any valid entry = `[]`: still
 * multi-tenant, nothing resolves (fail closed, never legacy by accident).
 */
export function parseBaseDomains(raw: string | undefined): string[] | null {
  if (raw === undefined || raw.trim() === "") return null;
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const d = cleanHostname(asciiLower(part.trim()));
    if (d && d.includes(".") && !out.includes(d)) out.push(d);
  }
  return out;
}

/**
 * Classify the request Host (what `new URL(request.url).host` gives; never a
 * forwarded header). A port is dropped; anything that is not a plain ASCII DNS
 * name (spaces, underscores, trailing dot, Unicode, over-long) is `invalid`.
 * Under a base domain only ONE label is a tenant label; deeper names are
 * `deep` (unknown). Other hosts are `external`: they can only match a tenant's
 * custom_host exactly.
 */
export function classifyHost(
  rawHost: string | null | undefined,
  baseDomains: readonly string[],
): HostClass {
  if (!rawHost || rawHost.length > MAX_RAW) return { kind: "invalid" };
  const portless = rawHost.replace(PORT, "");
  const host = cleanHostname(asciiLower(portless));
  if (host === null) return { kind: "invalid" };
  for (const base of baseDomains) {
    if (host === base) return { kind: "apex" };
    if (!host.endsWith(`.${base}`)) continue;
    const label = host.slice(0, -(base.length + 1));
    // a.b.shots.ar: no certificate, no tenant, and never a custom_host.
    if (label.includes(".")) return { kind: "deep" };
    return RESERVED_SUBDOMAINS.includes(label)
      ? { kind: "reserved" }
      : { kind: "label", label };
  }
  return { kind: "external", host };
}
