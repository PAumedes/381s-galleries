import { galleryPath } from "../gallery-path";
import { TENANT_1_ID } from "../constants";
import { tenantIdOf, tenantRowOf, type TenantRef } from "./tenant";
import { parseBaseDomains } from "./tenant-host";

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

/** Host of tenant #1's fixed `PUBLIC_ORIGIN` (null when unset or unusable). */
export function ownerHost(env: { PUBLIC_ORIGIN?: string }): string | null {
  const origin = validPublicOrigin(env);
  return origin ? new URL(origin).hostname : null;
}

/** A DNS label that may stand for a tenant (the same shape migration 0028 enforces). */
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/;

type OriginEnv = { PUBLIC_ORIGIN?: string; TENANT_BASE_DOMAIN?: string };

/**
 * THE canonical origin of a tenant, from data we hold (never from a request):
 * tenant #1 its fixed `PUBLIC_ORIGIN` (the old host stays canonical while
 * its clients' links are alive); then the tenant's `custom_host`; then its
 * `<subdomain>.<first TENANT_BASE_DOMAIN>`. Null when none applies (legacy
 * single-tenant mode without a PUBLIC_ORIGIN).
 */
export function canonicalOrigin(
  env: OriginEnv,
  tenant: TenantRef,
): string | null {
  const id = tenantIdOf(tenant);
  if (id.trim() === "") throw new Error("publicOrigin needs a tenant id");
  if (id === TENANT_1_ID) {
    const fixed = validPublicOrigin(env);
    if (fixed) return fixed;
  }
  const row = tenantRowOf(tenant);
  if (row.customHost) return validOrigin(`https://${row.customHost}`);
  return subdomainOrigin(env, row.subdomain);
}

/**
 * `https://<subdomain>.<first TENANT_BASE_DOMAIN>` from data we hold. Null
 * without a base domain or when `subdomain` is not a plain DNS label.
 */
export function subdomainOrigin(
  env: { TENANT_BASE_DOMAIN?: string },
  subdomain: string | null | undefined,
): string | null {
  const base = parseBaseDomains(env.TENANT_BASE_DOMAIN)?.[0];
  if (base && subdomain && LABEL.test(subdomain))
    return `https://${subdomain}.${base}`;
  return null;
}

/**
 * Origin of the links a page of `tenant` carries: its canonical origin, else
 * (legacy single-tenant mode or tests, where no host is known) the origin of
 * the request. Tenant #1 stays byte-identical to before.
 */
export function publicOrigin(
  env: OriginEnv,
  tenant: TenantRef,
  request: Request,
): string {
  return canonicalOrigin(env, tenant) ?? new URL(request.url).origin;
}

export function publicGalleryUrl(
  env: OriginEnv,
  tenant: TenantRef,
  request: Request,
  slug: string,
  clientSlug?: string | null,
): string {
  return `${publicOrigin(env, tenant, request)}${galleryPath(slug, clientSlug)}`;
}
