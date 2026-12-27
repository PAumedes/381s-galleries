import { data } from "react-router";

import { messagesForRequest } from "../../i18n/dictionaries";
import { isAdminPath, langCookie, type Lang } from "../../i18n/lang";
import { DEFAULT_TIMEZONE } from "../studio-time";
import { isAdmin } from "./auth";
import { getLogoVersions } from "./logo";
import { canonicalOrigin } from "./public-url";
import { getTenantBrand } from "./tenant-brand";
import { tenantIdOf, type TenantRef } from "./tenant";

/**
 * What the root loader sends to every page: language and strings, the studio's
 * public name, origin, timezone and logo versions, and the CSP nonce.
 */
export async function rootData(
  request: Request,
  env: Env,
  tenant: TenantRef,
  nonce: string,
) {
  // /admin (and its .data requests) use the admin_lang cookie; the public
  // site keeps ?lang= / lang cookie / Accept-Language. Admin strings are sent
  // only to a verified admin.
  const url = new URL(request.url);
  // Admin strings only for a verified admin (the verdict is cached per
  // request, so the admin route's own requireAdmin does not verify again).
  const verifiedAdmin =
    isAdminPath(url.pathname) &&
    (await isAdmin(request, env, tenantIdOf(tenant)));
  const { lang, messages } = messagesForRequest(request, verifiedAdmin);
  const brand = await getTenantBrand(env, tenant, request);
  const payload = {
    lang,
    messages,
    // Public canonical origin (not a secret): used by the client share URL.
    origin: canonicalOrigin(env, tenant) ?? undefined,
    studioName: brand.name,
    // The tenant's IANA timezone (validated): dates use it.
    timezone: brand.timezone,
    // Cache-busting versions of the uploaded logos (null = bundled logo).
    logo: await getLogoVersions(env, tenantIdOf(tenant)),
    // CSP nonce for the inline A2HS script (the browser hides it from the DOM
    // after parsing, and only the server render needs it).
    nonce,
  };
  return withLangCookie(url, lang, payload);
}

/** An explicit `?lang=` on a public page is remembered in the cookie. */
function withLangCookie<T>(url: URL, lang: Lang, payload: T) {
  const explicit = !isAdminPath(url.pathname) && url.searchParams.has("lang");
  return data(
    payload,
    explicit ? { headers: { "Set-Cookie": langCookie(lang) } } : undefined,
  );
}

/**
 * The same shape on the platform apex (T7.12): no tenant, so no query, and the
 * domain is the name. Never admin strings.
 */
export function platformRootData(
  request: Request,
  base: string,
  nonce: string,
) {
  const { lang, messages } = messagesForRequest(request);
  const noLogo: { onLight: string | null; onDark: string | null } = {
    onLight: null,
    onDark: null,
  };
  return withLangCookie(new URL(request.url), lang, {
    lang,
    messages,
    origin: `https://${base}` as string | undefined,
    studioName: base,
    timezone: DEFAULT_TIMEZONE,
    logo: noLogo,
    nonce,
    // The head links the platform's icons, not a studio's.
    platformIcons: true,
  });
}
