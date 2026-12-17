import { data } from "react-router";

import { messagesForRequest } from "../../i18n/dictionaries";
import { isAdminPath, langCookie } from "../../i18n/lang";
import { getStudioName } from "./admin";
import { isAdmin } from "./auth";
import { getLogoVersions } from "./logo";
import { validPublicOrigin } from "./public-url";
import type { Tenant } from "./tenant";
import { validTimezone } from "../studio-time";

/**
 * What the root loader sends to every page: language and strings, the studio's
 * public name, origin, timezone and logo versions, and the CSP nonce.
 */
export async function rootData(
  request: Request,
  env: Env,
  tenant: Tenant,
  nonce: string,
) {
  // /admin (and its .data requests) use the admin_lang cookie; the public
  // site keeps ?lang= / lang cookie / Accept-Language. Admin strings are sent
  // only to a verified admin.
  const url = new URL(request.url);
  // Admin strings only for a verified admin (the verdict is cached per
  // request, so the admin route's own requireAdmin does not verify again).
  const verifiedAdmin =
    isAdminPath(url.pathname) && (await isAdmin(request, env, tenant.id));
  const { lang, messages } = messagesForRequest(request, verifiedAdmin);
  const payload = {
    lang,
    messages,
    // Public canonical origin (not a secret): used by the client share URL.
    origin: validPublicOrigin(env) ?? undefined,
    studioName: await getStudioName(env, tenant.id, request),
    // Studio IANA timezone (env TIMEZONE, validated): admin dates use it.
    timezone: validTimezone(env.TIMEZONE),
    // Cache-busting versions of the uploaded logos (null = bundled logo).
    logo: await getLogoVersions(env, tenant.id),
    // CSP nonce for the inline A2HS script (the browser hides it from the DOM
    // after parsing, and only the server render needs it).
    nonce,
  };
  const explicit = !isAdminPath(url.pathname) && url.searchParams.has("lang");
  return data(
    payload,
    explicit ? { headers: { "Set-Cookie": langCookie(lang) } } : undefined,
  );
}
