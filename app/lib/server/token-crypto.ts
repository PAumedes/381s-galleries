import {
  b64urlDecode,
  b64urlEncode,
  decryptSecret,
  encryptSecret,
  hkdfBytes,
  tokenKeyBytes,
} from "./crypto";
import { TENANT_1_ID } from "../constants";
import { assertTenantId } from "./tenant";

/**
 * Stored Google tokens (T7.5). Envelope `v2.<iv>.<ciphertext>` (base64url):
 * AES-256-GCM under a key derived by HKDF from TOKEN_KEY and the tenant id, with
 * `<tenant id>\n<setting key>` as AAD. A ciphertext copied into another tenant's
 * row (or into the other token row of the same tenant) therefore fails the
 * GCM tag check twice over.
 *
 * LEGACY `<iv>.<ciphertext>` (plain TOKEN_KEY, no AAD) is what tenant #1 stored
 * before T7.5. It is readable for tenant #1 ONLY, so the owner does not have to
 * reconnect; callers re-encrypt it on their next write (`legacy: true`).
 */
const VERSION = "v2";
const enc = new TextEncoder();
const dec = new TextDecoder();

/** HKDF labels: one derived key per use and tenant. */
const TOKEN_LABEL = "381s-galleries/token-key/v2";
const PIN_COPY_LABEL = "381s-galleries/pin-copy/v1";

async function tenantKey(
  tokenKey: string,
  tenantId: string,
  usage: KeyUsage,
  label = TOKEN_LABEL,
): Promise<CryptoKey> {
  const bytes = await hkdfBytes(
    tokenKeyBytes(tokenKey),
    `${label}/tenant/${tenantId}`,
  );
  return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, [usage]);
}

const aad = (tenantId: string, purpose: string) =>
  enc.encode(`${tenantId}\n${purpose}`);

/** `purpose` is the settings key the value is stored under. */
export async function encryptTenantSecret(
  plain: string,
  tokenKey: string,
  tenantId: string,
  purpose: string,
): Promise<string> {
  assertTenantId(tenantId);
  const key = await tenantKey(tokenKey, tenantId, "encrypt");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: aad(tenantId, purpose) },
    key,
    enc.encode(plain),
  );
  return `${VERSION}.${b64urlEncode(iv)}.${b64urlEncode(new Uint8Array(ct))}`;
}

/** Throws on a malformed, tampered, foreign-tenant or foreign-setting value. */
export async function decryptTenantSecret(
  ciphertext: string,
  tokenKey: string,
  tenantId: string,
  purpose: string,
): Promise<{ plain: string; legacy: boolean }> {
  assertTenantId(tenantId);
  const parts = ciphertext.split(".");
  if (parts.length === 2) {
    // Only tenant #1 ever wrote this form.
    if (tenantId !== TENANT_1_ID) throw new Error("legacy envelope refused");
    return { plain: await decryptSecret(ciphertext, tokenKey), legacy: true };
  }
  const [version, ivB64, ctB64] = parts;
  if (parts.length !== 3 || version !== VERSION || !ivB64 || !ctB64) {
    throw new Error("invalid ciphertext");
  }
  const key = await tenantKey(tokenKey, tenantId, "decrypt");
  const pt = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: b64urlDecode(ivB64),
      additionalData: aad(tenantId, purpose),
    },
    key,
    b64urlDecode(ctB64),
  );
  return { plain: dec.decode(pt), legacy: false };
}

/**
 * Tenant #1 keeps WRITING the legacy envelope unless `TOKEN_V2_TENANT1` is
 * exactly "1": the previous release reads a 3-part value as malformed and
 * disconnects, so a rollback after a v2 write would lose the owner's Google
 * connection. Every other tenant always writes v2 (none existed before T7.5).
 * Reads accept both for tenant #1 regardless.
 */
export function writesV2(
  env: { TOKEN_V2_TENANT1?: string },
  tenantId: string,
): boolean {
  return tenantId !== TENANT_1_ID || env.TOKEN_V2_TENANT1 === "1";
}

/** Encrypts for storage under `purpose` with the envelope `writesV2` allows. */
export async function sealTenantSecret(
  env: { TOKEN_KEY: string; TOKEN_V2_TENANT1?: string },
  tenantId: string,
  purpose: string,
  plain: string,
): Promise<string> {
  assertTenantId(tenantId);
  return writesV2(env, tenantId)
    ? encryptTenantSecret(plain, env.TOKEN_KEY, tenantId, purpose)
    : encryptSecret(plain, env.TOKEN_KEY);
}

/**
 * The admin-only readable copy of a PIN (`pin_enc`): `v1.<iv>.<ciphertext>`,
 * AES-256-GCM under its own per-tenant key derived from TOKEN_KEY. The AAD
 * binds it to tenant, table, row AND the PIN hash stored next to it, so a copy
 * moved elsewhere, or left behind by a writer that only changed the hash, does
 * not open. Never used for verification.
 */
export interface PinCopyRef {
  tenantId: string;
  table: "galleries" | "clients";
  rowId: string;
  pinHash: string;
}

const PIN_COPY_VERSION = "v1";

const pinAad = (r: PinCopyRef) =>
  aad(r.tenantId, `${r.table}\n${r.rowId}\n${r.pinHash}`);

export async function sealPinCopy(
  pin: string,
  tokenKey: string,
  ref: PinCopyRef,
): Promise<string> {
  assertTenantId(ref.tenantId);
  const key = await tenantKey(
    tokenKey,
    ref.tenantId,
    "encrypt",
    PIN_COPY_LABEL,
  );
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: pinAad(ref) },
    key,
    enc.encode(pin),
  );
  return `${PIN_COPY_VERSION}.${b64urlEncode(iv)}.${b64urlEncode(new Uint8Array(ct))}`;
}

/** Throws unless `value` was sealed for exactly `ref` with this TOKEN_KEY. */
export async function openPinCopy(
  value: string,
  tokenKey: string,
  ref: PinCopyRef,
): Promise<string> {
  assertTenantId(ref.tenantId);
  const [version, ivB64, ctB64, ...rest] = value.split(".");
  if (version !== PIN_COPY_VERSION || !ivB64 || !ctB64 || rest.length)
    throw new Error("invalid ciphertext");
  const key = await tenantKey(
    tokenKey,
    ref.tenantId,
    "decrypt",
    PIN_COPY_LABEL,
  );
  const pt = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: b64urlDecode(ivB64), additionalData: pinAad(ref) },
    key,
    b64urlDecode(ctB64),
  );
  return dec.decode(pt);
}
