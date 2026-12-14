import { galleryPath } from "../gallery-path";
import { TENANT_1_ID } from "../constants";

/**
 * `raw` as an origin when it is a usable one: https only (http allowed for
 * localhost), no credentials. Path and query are dropped. Null otherwise.
 */
export function validOrigin(raw: string | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    const u = new URL(trimmed);
    const local =
      u.hostname === "localhost" ||
      u.hostname === "127.0.0.1" ||
      u.hostname === "[::1]";
    const okProto =
      u.protocol === "https:" || (local && u.protocol === "http:");
    if (okProto && !u.username && !u.password) return u.origin;
  } catch {
    // invalid
  }
  return null;
}

/**
 * Canonical public origin for links shown to the photographer (share panel,
 * QR, print card). Never derived from the Host header when `PUBLIC_ORIGIN` is
 * valid: https only (http allowed for localhost), no credentials/path.
 */
export function validPublicOrigin(env: {
  PUBLIC_ORIGIN?: string;
}): string | null {
  return validOrigin(env.PUBLIC_ORIGIN);
}

/**
 * Origin of the links a page of `tenantId` carries. Tenant #1 keeps the fixed
 * `PUBLIC_ORIGIN` (byte-identical to before). Any other tenant uses the origin
 * of the request: the tenant gate resolved the tenant FROM that Host, so it is
 * that tenant's own host; `PUBLIC_ORIGIN` is tenant #1's and would point B's
 * share links and OG tags at another account's site. (T7.7: per-tenant
 * canonical/custom host.)
 */
export function publicOrigin(
  env: { PUBLIC_ORIGIN?: string },
  tenantId: string,
  request: Request,
): string {
  if (typeof tenantId !== "string" || tenantId.trim() === "")
    throw new Error("publicOrigin needs a tenant id");
  const own = new URL(request.url).origin;
  return tenantId === TENANT_1_ID ? (validPublicOrigin(env) ?? own) : own;
}

export function publicGalleryUrl(
  env: { PUBLIC_ORIGIN?: string },
  tenantId: string,
  request: Request,
  slug: string,
  clientSlug?: string | null,
): string {
  return `${publicOrigin(env, tenantId, request)}${galleryPath(slug, clientSlug)}`;
}
