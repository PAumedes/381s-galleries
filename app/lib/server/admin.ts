import { crossSite } from "./access";
import { requireAdmin } from "./auth";
import type { TenantRef } from "./tenant";
import { getTenantBrand } from "./tenant-brand";
import { NOSNIFF, PRIVATE_NO_STORE } from "./http";

/** Response headers every admin page and action must carry. */
export function adminHeaders(): Record<string, string> {
  return {
    "Cache-Control": PRIVATE_NO_STORE,
    "X-Robots-Tag": "noindex, nofollow",
    "X-Frame-Options": "DENY",
    ...NOSNIFF,
  };
}

/**
 * Guard for every admin mutation (React Router action): admin first (401),
 * then cross-site refusal (403).
 */
export async function adminAction(
  request: Request,
  env: Parameters<typeof requireAdmin>[1],
  tenantId: string,
): Promise<void> {
  await requireAdmin(request, env, tenantId);
  if (crossSite(request)) throw new Response("Forbidden", { status: 403 });
}

const ID_RE = /^[A-Za-z0-9_-]{10,200}$/;

/**
 * Drive folder id from a pasted folder URL (scheme optional; /drive/folders/<id>,
 * /drive/u/N/folders/<id>, /drive/mobile/folders/<id>, open?id=<id>; extra
 * path segments, query and fragment ignored) or a bare id. Null otherwise.
 */
export function parseDriveFolderId(input: string): string | null {
  const v = input.trim();
  if (ID_RE.test(v)) return v;
  let u: URL;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(v) ? v : `https://${v}`);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.hostname !== "drive.google.com") return null;
  const m = /^\/drive\/(?:u\/\d+\/|mobile\/)?folders\/([^/]+)(?:\/.*)?$/.exec(
    u.pathname,
  );
  const id = m
    ? m[1]
    : u.pathname === "/open"
      ? u.searchParams.get("id")
      : null;
  return id && ID_RE.test(id) ? id : null;
}

export { STUDIO_NAME_MAX, validStudioName } from "./tenant-brand";

/** Studio name of the tenant (see `getTenantBrand`); cached per request. */
export async function getStudioName(
  env: Pick<Env, "DB" | "STUDIO_NAME" | "TIMEZONE">,
  tenant: TenantRef,
  request?: Request,
): Promise<string> {
  return (await getTenantBrand(env, tenant, request)).name;
}
