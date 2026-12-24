import { and, eq, inArray } from "drizzle-orm";
import { schema } from "../../db";
import { TENANT_1_ID } from "../constants";
import { assertTenantId } from "./tenant";
import { readFirst, readKeys, tenantKey } from "./r2-keys";
import { forTenant } from "./tenant-db";
import {
  deleteTenantSetting,
  putTenantSetting,
  SETTINGS_KEYS,
} from "./settings";
import {
  LOGO_MAX_BYTES,
  LOGO_TYPES,
  LOGO_VARIANTS,
  isLogoVariant,
} from "./logo-types";
import type { LogoCheck, LogoType, LogoVariant } from "./logo-types";
import { logoNotFound, logoResponse } from "./logo-response";
import { validateLogo } from "./logo-validate";

// Public facade: byte validation lives in logo-validate/logo-svg, shared types
// in logo-types; this module stores and serves the logos.
export {
  LOGO_MAX_BYTES,
  LOGO_TYPES,
  LOGO_VARIANTS,
  isLogoVariant,
} from "./logo-types";
export type { LogoCheck, LogoError, LogoType, LogoVariant } from "./logo-types";
export { validateLogo } from "./logo-validate";

/** Multipart framing and the other form fields on top of the file itself. */
const FORM_OVERHEAD_BYTES = 16 * 1024;
export const SETUP_BODY_MAX_BYTES = LOGO_MAX_BYTES + FORM_OVERHEAD_BYTES;

/**
 * Fixed R2 key prefixes and settings rows per variant. The object key is
 * `<prefix>-<v>` where `v` is the server-computed content hash: nothing in a
 * key comes from user input.
 */
const SLOTS: Record<LogoVariant, { r2Prefix: string; setting: string }> = {
  "on-light": {
    r2Prefix: "brand/logo-on-light",
    setting: SETTINGS_KEYS.logoOnLight,
  },
  "on-dark": {
    r2Prefix: "brand/logo-on-dark",
    setting: SETTINGS_KEYS.logoOnDark,
  },
};
/** Tenant-independent object name; `r2-keys` turns it into the tenant's key (and tenant #1's legacy key). */
const nameOf = (variant: LogoVariant, v: string) =>
  `${SLOTS[variant].r2Prefix}-${v}`;

/** Best-effort delete of a logo object under every key it may have (the tenant's, plus tenant #1's legacy one). */
const dropObject = (
  env: Pick<Env, "CACHE">,
  tenantId: string,
  variant: LogoVariant,
  v: string,
) => env.CACHE.delete(readKeys(tenantId, nameOf(variant, v))).catch(() => {});

/**
 * Reads a request body but gives up (null) as soon as it exceeds `max`:
 * Content-Length is checked first, then the stream is counted chunk by chunk.
 */
export async function readBodyLimited(
  request: Request,
  max: number,
): Promise<Uint8Array<ArrayBuffer> | null> {
  const declared = Number(request.headers.get("Content-Length"));
  if (Number.isFinite(declared) && declared > max) {
    await request.body?.cancel().catch(() => {});
    return null;
  }
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

// ---- storage (R2 object `<prefix>-<v>` + settings row `{t: type, v: version}`) ----

interface LogoMeta {
  t: LogoType;
  v: string;
}
const VERSION_RE = /^[0-9a-f]{16}$/;

function parseMeta(raw: string | undefined): LogoMeta | null {
  if (!raw) return null;
  try {
    const m = JSON.parse(raw) as Partial<LogoMeta> | null;
    if (
      m &&
      typeof m.t === "string" &&
      (LOGO_TYPES as readonly string[]).includes(m.t) &&
      typeof m.v === "string" &&
      VERSION_RE.test(m.v)
    )
      return { t: m.t as LogoType, v: m.v };
  } catch {
    /* corrupt row: treated as "no custom logo" */
  }
  return null;
}

/** Version of an uploaded logo from its stored setting, or null (none, corrupt). */
export const storedLogoVersion = (raw: string | undefined): string | null =>
  parseMeta(raw)?.v ?? null;

async function readMetas(
  env: Pick<Env, "DB">,
  tenantId: string,
): Promise<Record<LogoVariant, LogoMeta | null>> {
  const out: Record<LogoVariant, LogoMeta | null> = {
    "on-light": null,
    "on-dark": null,
  };
  // An invalid tenant fails closed (never "bundled logo"); only the query is guarded.
  const { db } = forTenant(env, tenantId);
  try {
    const rows = await db
      .select()
      .from(schema.settings)
      .where(
        and(
          eq(schema.settings.tenantId, tenantId),
          inArray(
            schema.settings.key,
            LOGO_VARIANTS.map((v) => SLOTS[v].setting),
          ),
        ),
      );
    for (const v of LOGO_VARIANTS)
      out[v] = parseMeta(rows.find((r) => r.key === SLOTS[v].setting)?.value);
  } catch {
    /* DB trouble: fall back to the bundled logo */
  }
  return out;
}

/** Public, non-secret cache-busting versions (null = the bundled logo). */
export async function getLogoVersions(
  env: Pick<Env, "DB">,
  tenantId: string,
): Promise<{ onLight: string | null; onDark: string | null }> {
  const m = await readMetas(env, tenantId);
  return { onLight: m["on-light"]?.v ?? null, onDark: m["on-dark"]?.v ?? null };
}

/**
 * Content hash that names the R2 object (under the tenant's `t/<id>/` prefix
 * since T7.3). Every tenant but #1 mixes its id in: that predates the prefix and
 * is kept so tenant #1's versions (and its legacy keys) stay byte-for-byte what
 * they were, and no tenant's `?v=` is another tenant's content hash.
 */
async function versionOf(
  b: Uint8Array<ArrayBuffer>,
  tenantId: string,
): Promise<string> {
  const salt =
    tenantId === TENANT_1_ID
      ? new Uint8Array()
      : new TextEncoder().encode(`${tenantId}:`);
  const input = new Uint8Array(salt.length + b.length);
  input.set(salt);
  input.set(b, salt.length);
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", input));
  return [...d.slice(0, 8)]
    .map((x) => x.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Validates, then stores. Objects are versioned (`<prefix>-<v>`), so a new
 * upload never overwrites the one the pointer names: put the object, write the
 * pointer (the commit point), then drop the old object best-effort.
 */
export async function saveLogo(
  env: Pick<Env, "DB" | "CACHE">,
  tenantId: string,
  variant: LogoVariant,
  bytes: Uint8Array<ArrayBuffer>,
): Promise<LogoCheck> {
  assertTenantId(tenantId); // before any R2 write
  const check = validateLogo(bytes);
  if (!check.ok) return check;
  const v = await versionOf(bytes, tenantId);
  const key = tenantKey(tenantId, nameOf(variant, v));
  await env.CACHE.put(key, bytes, {
    httpMetadata: { contentType: check.type },
    customMetadata: { v },
  });
  const previous = (await readMetas(env, tenantId))[variant];
  try {
    await putTenantSetting(
      env,
      tenantId,
      SLOTS[variant].setting,
      JSON.stringify({ t: check.type, v }),
    );
  } catch (err) {
    // Not committed: the old pointer and its object are untouched.
    if (previous?.v !== v) await env.CACHE.delete(key).catch(() => {});
    throw err;
  }
  if (previous && previous.v !== v)
    await dropObject(env, tenantId, variant, previous.v);
  return check;
}

/** Back to the bundled logos: clears the pointers first, then the objects. */
export async function resetLogos(
  env: Pick<Env, "DB" | "CACHE">,
  tenantId: string,
): Promise<void> {
  assertTenantId(tenantId); // before any write or delete
  const metas = await readMetas(env, tenantId);
  for (const variant of LOGO_VARIANTS)
    await deleteTenantSetting(env, tenantId, SLOTS[variant].setting);
  for (const variant of LOGO_VARIANTS) {
    const m = metas[variant];
    if (m) await dropObject(env, tenantId, variant, m.v);
  }
}

/** Public resource: GET /brand/logo/:variant?v=<version>. */
export async function serveLogo(
  request: Request,
  variant: string | undefined,
  env: Pick<Env, "DB" | "CACHE">,
  tenantId: string,
  /**
   * A short cache life whatever the version: the apex copy of a listed studio's
   * logo (T7.12), so an opt-out soon takes effect in browsers too.
   */
  { briefly = false } = {},
): Promise<Response> {
  assertTenantId(tenantId); // before any read
  if (!isLogoVariant(variant)) return logoNotFound();
  const meta = (await readMetas(env, tenantId))[variant];
  if (!meta) return logoNotFound();
  const obj = await readFirst(
    env.CACHE,
    readKeys(tenantId, nameOf(variant, meta.v)),
    (o) => o.customMetadata?.v === meta.v,
  );
  if (!obj) return logoNotFound();
  const asked = new URL(request.url).searchParams.get("v");
  return logoResponse(
    obj,
    meta.t,
    briefly
      ? "public, max-age=300"
      : asked === meta.v
        ? "public, max-age=31536000, immutable"
        : "public, max-age=0, must-revalidate",
  );
}
