import { TENANT_1_ID } from "../constants";
import { forPlatform } from "./tenant-db";
import { parseBaseDomains } from "./tenant-host";

/** `tenant_admins.email` is at most this long (migration 0028 CHECK). */
const EMAIL_MAX = 254;
/** Whitespace or a list separator inside an address (control characters are checked by code). */
const NOT_AN_ADDRESS = /[\s,;]/;

/**
 * The one form an admin email is compared in: trimmed, lowercased. Null for
 * anything that cannot be an address (blank, too long, inner whitespace or
 * control characters, a list): such a value is nobody, never "the empty admin".
 */
export function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const email = raw.trim().toLowerCase();
  if (email === "" || email.length > EMAIL_MAX) return null;
  if (NOT_AN_ADDRESS.test(email)) return null;
  for (let i = 0; i < email.length; i++) {
    const c = email.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return null; // NUL, CR, LF, other controls
  }
  return email;
}

type TenantAdminEnv = Pick<Env, "DB"> &
  Partial<Pick<Env, "ADMIN_EMAIL" | "TENANT_BASE_DOMAIN">>;

/**
 * Is `email` (already verified by Cloudflare Access) an admin of THIS tenant?
 * Fails closed: a blank tenant, a blank email or any D1 error is "no".
 *
 * - Legacy single-tenant mode (TENANT_BASE_DOMAIN unset): the old rule, the
 *   email is ADMIN_EMAIL; `tenant_admins` is not read.
 * - Multi-tenant: the email has a `tenant_admins` row for the tenant. BOOTSTRAP
 *   PATH: migration 0028 cannot seed tenant #1's admin (it does not know
 *   ADMIN_EMAIL), so for tenant #1 ONLY the legacy ADMIN_EMAIL is admin as
 *   well (the set is rows UNION ADMIN_EMAIL, and it costs no query). On any
 *   other tenant ADMIN_EMAIL grants nothing.
 */
export async function isTenantAdmin(
  env: TenantAdminEnv,
  tenantId: string,
  email: string,
): Promise<boolean> {
  const who = normalizeEmail(email);
  if (!who || typeof tenantId !== "string" || tenantId.trim() === "")
    return false;
  const owner = normalizeEmail(env.ADMIN_EMAIL);
  const legacyOwner = owner !== null && who === owner;
  if (parseBaseDomains(env.TENANT_BASE_DOMAIN) === null) return legacyOwner;
  if (legacyOwner && tenantId === TENANT_1_ID) return true;
  try {
    const row = await forPlatform(env)
      .prepare(
        "SELECT 1 AS ok FROM tenant_admins WHERE tenant_id = ?1 AND email = ?2",
      )
      .bind(tenantId, who)
      .first<{ ok: number }>();
    return row !== null;
  } catch {
    return false;
  }
}
