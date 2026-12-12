import { crossSite } from "./access";
import { requireAdmin } from "./auth";
import { getTenantSetting, SETTINGS_KEYS } from "./settings";
import { TENANT_1_ID } from "../constants";
import { DEFAULT_STUDIO_NAME } from "../default-studio-name";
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
 * then cross-site refusal (403). Returns the admin email (lowercased).
 */
export async function adminAction(
  request: Request,
  env: Parameters<typeof requireAdmin>[1],
): Promise<string> {
  await requireAdmin(request, env);
  if (crossSite(request)) throw new Response("Forbidden", { status: 403 });
  return (env.ADMIN_EMAIL ?? "").trim().toLowerCase();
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

export const STUDIO_NAME_MAX = 60;

/** Trimmed studio name if valid (1-60 chars, no control characters), else null. */
export function validStudioName(input: string): string | null {
  const v = input.trim();
  if (v.length < 1 || v.length > STUDIO_NAME_MAX) return null;
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(v)) return null;
  // Needs at least one visible character (letters, marks, numbers, punctuation, symbols).
  if (
    !/[\p{L}\p{N}\p{P}\p{S}]/u.test(
      v.replace(/[\u3164\uFFA0\u115F\u1160]/gu, ""),
    )
  )
    return null;
  return v;
}

/**
 * Fallback without its own setting: env STUDIO_NAME is tenant #1's brand, so
 * only tenant #1 may show it (valid, else the neutral default; never raw env
 * text). Every other tenant gets the neutral default (its `tenants.name` is
 * T7.7's: reading it here would add a D1 query).
 */
function fallbackStudioName(
  env: { STUDIO_NAME?: string },
  tenantId: string,
): string {
  return tenantId === TENANT_1_ID
    ? (validStudioName(env.STUDIO_NAME ?? "") ?? DEFAULT_STUDIO_NAME)
    : DEFAULT_STUDIO_NAME;
}

/** Per request AND tenant: one request never serves another tenant's name. */
const nameCache = new WeakMap<Request, Map<string, Promise<string>>>();

/** Studio name of the tenant: its setting first, env STUDIO_NAME fallback; cached per request. */
export function getStudioName(
  env: Pick<Env, "DB" | "STUDIO_NAME">,
  tenantId: string,
  request?: Request,
): Promise<string> {
  const hit = request && nameCache.get(request)?.get(tenantId);
  if (hit) return hit;
  const p = (async () => {
    try {
      const v = await getTenantSetting(env, tenantId, SETTINGS_KEYS.studioName);
      return (v && validStudioName(v)) || fallbackStudioName(env, tenantId);
    } catch {
      return fallbackStudioName(env, tenantId);
    }
  })();
  if (request) {
    const perTenant = nameCache.get(request) ?? new Map();
    perTenant.set(tenantId, p);
    nameCache.set(request, perTenant);
  }
  return p;
}
