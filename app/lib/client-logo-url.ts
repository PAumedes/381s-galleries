/**
 * Public URL of a client's logo (T6.61). The slug names the client; `v` is the
 * random version token of the stored logo and is REQUIRED by the route, so the
 * URL cannot be built from the slug alone (and a new upload changes it).
 */
export const clientLogoPath = (slug: string, v: string): string =>
  `/brand/client-logo/${encodeURIComponent(slug)}?v=${encodeURIComponent(v)}`;

/** What a public page carries about a client's logo: the token and the alt text. */
export type ClientLogoRef = { v: string; name: string };
