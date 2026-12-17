import { TENANT_1_ID } from "../../constants";
import { adminAction } from "../admin";
import { requireAdmin } from "../auth";
import { parseBaseDomains } from "../tenant-host";
import { notFound } from "./result";

type OwnerEnv = Pick<Env, "TENANT_BASE_DOMAIN">;

/**
 * The platform owner is tenant #1's admins (its `tenant_admins` rows and
 * ADMIN_EMAIL), on tenant #1's own host. Nothing else exists to compare: an
 * admin of any other tenant is an admin of that tenant only. The manager needs
 * multi-tenant mode (legacy single-tenant mode has no other tenant to manage).
 * No query: the admin check already proved who they are on THIS tenant.
 */
export const isPlatformTenant = (env: OwnerEnv, tenantId: string): boolean =>
  parseBaseDomains(env.TENANT_BASE_DOMAIN) !== null && tenantId === TENANT_1_ID;

/** Loader guard: admin of the Host's tenant (401), then the platform owner (404 for everyone else). */
export async function requirePlatformOwner(
  request: Request,
  env: Parameters<typeof requireAdmin>[1],
  tenantId: string,
): Promise<void> {
  await requireAdmin(request, env, tenantId);
  if (!isPlatformTenant(env, tenantId)) throw notFound();
}

/** Action guard: the same, plus the cross-site refusal (403) of every admin mutation. */
export async function requirePlatformOwnerAction(
  request: Request,
  env: Parameters<typeof requireAdmin>[1],
  tenantId: string,
): Promise<void> {
  await adminAction(request, env, tenantId);
  if (!isPlatformTenant(env, tenantId)) throw notFound();
}
