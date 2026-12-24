import { TENANT_1_ID } from "../constants";
import { DEFAULT_STUDIO_NAME } from "../default-studio-name";
import { DEFAULT_TIMEZONE, parseTimezone } from "../studio-time";
import { getTenantSettings, SETTINGS_KEYS } from "./settings";
import { tenantIdOf, tenantRowOf, type TenantRef } from "./tenant";

export const STUDIO_NAME_MAX = 60;

/** Trimmed studio name if valid (1-60 chars, no control characters), else null. */
export function validStudioName(input: string): string | null {
  const v = input.trim();
  if (v.length < 1 || v.length > STUDIO_NAME_MAX) return null;
  if (/[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Zl}\p{Zp}]/u.test(v)) return null;
  // Needs at least one visible character (letters, marks, numbers, punctuation, symbols).
  if (
    !/[\p{L}\p{N}\p{P}\p{S}]/u.test(
      v.replace(/[\u2800\u3164\uFFA0\u115F\u1160]/gu, ""),
    )
  )
    return null;
  return v;
}

/** What a tenant shows as its own: the name and the timezone of its dates. */
export interface TenantBrand {
  name: string;
  timezone: string;
}

type BrandEnv = Pick<Env, "DB" | "STUDIO_NAME" | "TIMEZONE">;

const text = (v: unknown) => (typeof v === "string" ? v : "");

/**
 * Fallback without its own setting. Tenant #1 shows the env brand (STUDIO_NAME,
 * TIMEZONE: today's values); every other tenant its own `tenants` row, never
 * the env, and the neutral default when the row has nothing usable.
 */
function fallbackBrand(env: Partial<BrandEnv>, ref: TenantRef): TenantBrand {
  const row = tenantRowOf(ref);
  const own = [validStudioName(text(row.name))];
  const ownZone = [parseTimezone(row.timezone)];
  if (tenantIdOf(ref) === TENANT_1_ID) {
    own.unshift(validStudioName(text(env.STUDIO_NAME)));
    ownZone.unshift(parseTimezone(env.TIMEZONE));
  }
  return {
    name: own.find((n) => n) ?? DEFAULT_STUDIO_NAME,
    timezone: ownZone.find((z) => z) ?? DEFAULT_TIMEZONE,
  };
}

/** The name a studio shows: its own setting (`stored`), else the fallback. */
export const studioNameFrom = (
  env: Partial<BrandEnv>,
  ref: TenantRef,
  stored: string | undefined,
): string => validStudioName(stored ?? "") ?? fallbackBrand(env, ref).name;

/** Per request AND tenant: one request never serves another tenant's brand. */
const brandCache = new WeakMap<Request, Map<string, Promise<TenantBrand>>>();

async function readBrand(env: BrandEnv, ref: TenantRef): Promise<TenantBrand> {
  const fallback = fallbackBrand(env, ref);
  try {
    const s = await getTenantSettings(env, tenantIdOf(ref), [
      SETTINGS_KEYS.studioName,
      SETTINGS_KEYS.studioTimezone,
    ]);
    return {
      name: studioNameFrom(env, ref, s.get(SETTINGS_KEYS.studioName)),
      timezone:
        parseTimezone(s.get(SETTINGS_KEYS.studioTimezone)) ?? fallback.timezone,
    };
  } catch {
    return fallback;
  }
}

/**
 * The name and timezone of a tenant: its own settings first (admin setup),
 * then the fallback (see `fallbackBrand`). ONE settings query for both,
 * cached per request.
 */
export function getTenantBrand(
  env: BrandEnv,
  ref: TenantRef,
  request?: Request,
): Promise<TenantBrand> {
  const id = tenantIdOf(ref);
  const hit = request && brandCache.get(request)?.get(id);
  if (hit) return hit;
  const p = readBrand(env, ref);
  if (request) {
    const perTenant = brandCache.get(request) ?? new Map();
    perTenant.set(id, p);
    brandCache.set(request, perTenant);
  }
  return p;
}
