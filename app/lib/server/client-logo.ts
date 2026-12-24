import { unlockedForClient, type AccessEnv } from "./access";
import { ClientError } from "./clients";
import { PRIVATE_NO_STORE } from "./http";
import { LOGO_TYPES, validateLogo } from "./logo";
import { logoNotFound, logoResponse } from "./logo-response";
import type { LogoCheck, LogoType } from "./logo";
import { isAllowedSlug } from "./slug";
import { readFirst, readKeys, tenantKey } from "./r2-keys";
import { forTenant } from "./tenant-db";

/**
 * One logo per client (T6.61), stored like the studio logo: the object in R2
 * under a versioned key, the pointer (validated type + version) on the client
 * row. The key is `brand/client-logo-<client id>-<v>`: the id comes from D1 and
 * `v` is a server-made random token, nothing from user input.
 */
export const CLIENT_LOGO_R2_PREFIX = "brand/client-logo-";
/** Tenant-independent object name; `r2-keys` makes it `t/<tenant>/<name>` (tenant #1 also has the legacy key). */
const nameOf = (clientId: string, v: string) =>
  `${CLIENT_LOGO_R2_PREFIX}${clientId}-${v}`;

/**
 * Best-effort delete of the object(s) behind a logo name (the tenant's key and,
 * for tenant #1, the legacy one): never throws, logs the error name only (no key, no detail).
 */
async function deleteObjectQuietly(
  env: Pick<Env, "CACHE">,
  tenantId: string,
  name: string,
) {
  await deleteKeysQuietly(env, readKeys(tenantId, name));
}

async function deleteKeysQuietly(
  env: Pick<Env, "CACHE">,
  key: string | string[],
) {
  try {
    await env.CACHE.delete(key);
  } catch (err) {
    console.error(
      "client logo object delete failed",
      err instanceof Error ? err.name : "error",
    );
  }
}

type Pointer = { logo_type: string | null; logo_v: string | null };
type LogoEnv = Pick<Env, "DB" | "CACHE">;

/**
 * Random, not a content hash: the version is the unguessable part of the
 * public URL, so a visitor who owns the same file (e.g. a public brand logo)
 * cannot compute it and open the logo of a client whose page they cannot see.
 */
function newVersion(): string {
  const b = crypto.getRandomValues(new Uint8Array(8));
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

async function readPointer(
  env: Pick<Env, "DB">,
  tenantId: string,
  clientId: string,
): Promise<Pointer | null> {
  return forTenant(env, tenantId)
    .prepare(
      "SELECT logo_type, logo_v FROM clients WHERE id = ?1 AND tenant_id = ?2",
    )
    .bind(clientId, tenantId)
    .first<Pointer>();
}

/** A refused file, or "conflict": another upload for this client won the race (try again). */
export type ClientLogoSave = LogoCheck | { ok: false; error: "conflict" };

/**
 * Validates (same rules and limits as the studio logo), then stores: put the
 * new object, write the pointer (the commit point), then delete the old object
 * best-effort. A refused file changes nothing; an unknown client is notFound
 * and leaves no object behind.
 */
export async function saveClientLogo(
  env: LogoEnv,
  tenantId: string,
  clientId: string,
  bytes: Uint8Array<ArrayBuffer>,
): Promise<ClientLogoSave> {
  const check = validateLogo(bytes);
  if (!check.ok) return check;
  const previous = await readPointer(env, tenantId, clientId);
  if (!previous) throw new ClientError("notFound");
  const v = newVersion();
  const key = tenantKey(tenantId, nameOf(clientId, v));
  await env.CACHE.put(key, bytes, {
    httpMetadata: { contentType: check.type },
    customMetadata: { v },
  });
  let changes: number;
  try {
    // Compare-and-swap on the pointer we read: a concurrent upload that
    // committed first makes this one lose (and clean up its own object).
    const res = await forTenant(env, tenantId)
      .prepare(
        "UPDATE clients SET logo_type = ?1, logo_v = ?2 WHERE id = ?3 AND tenant_id = ?5 AND logo_v IS ?4",
      )
      .bind(check.type, v, clientId, previous.logo_v, tenantId)
      .run();
    changes = res.meta.changes;
  } catch (err) {
    // Not committed: the old pointer and its object are untouched.
    await deleteKeysQuietly(env, key);
    throw err;
  }
  if (!changes) {
    await deleteKeysQuietly(env, key);
    if (!(await readPointer(env, tenantId, clientId)))
      throw new ClientError("notFound");
    return { ok: false, error: "conflict" };
  }
  if (previous.logo_v)
    await deleteObjectQuietly(env, tenantId, nameOf(clientId, previous.logo_v));
  return check;
}

/**
 * "Quitar logo": clears the pointer first, then deletes the object. False when
 * the client does not exist; removing a logo that is not there is a success.
 */
export async function removeClientLogo(
  env: LogoEnv,
  tenantId: string,
  clientId: string,
): Promise<boolean> {
  const previous = await readPointer(env, tenantId, clientId);
  if (!previous) return false;
  await forTenant(env, tenantId)
    .prepare(
      "UPDATE clients SET logo_type = NULL, logo_v = NULL WHERE id = ?1 AND tenant_id = ?2",
    )
    .bind(clientId, tenantId)
    .run();
  if (previous.logo_v)
    await deleteObjectQuietly(env, tenantId, nameOf(clientId, previous.logo_v));
  return true;
}

/** The R2 name of the client's logo object, or null (read before the client row goes). */
export async function clientLogoKey(
  env: Pick<Env, "DB">,
  tenantId: string,
  clientId: string,
): Promise<string | null> {
  const p = await readPointer(env, tenantId, clientId);
  return p?.logo_v ? nameOf(clientId, p.logo_v) : null;
}

/**
 * After the client row is deleted: removes the stored object. Best effort and
 * it never fails the delete (an R2 outage must not make a client undeletable);
 * a failure leaves one unreachable object (no sweep covers `brand/`, see PLAN).
 */
export async function purgeClientLogoObject(
  env: Pick<Env, "CACHE">,
  tenantId: string,
  name: string | null,
): Promise<void> {
  if (name) await deleteObjectQuietly(env, tenantId, name);
}

/** Private: a capability URL (needs the token), so no shared cache should keep it. */
const CLIENT_LOGO_CACHE = "private, max-age=31536000, immutable";
/** Behind a client PIN: nothing keeps it, so a changed PIN applies at once. */
const GATED_LOGO_CACHE = PRIVATE_NO_STORE;

/**
 * The client whose logo this URL names (right slug, exact current version, a
 * known type), or null. The slug is looked up in the tenant of the Host only: a
 * slug of another tenant is a missing slug.
 */
async function findServableRow(
  request: Request,
  env: Pick<Env, "DB">,
  tenantId: string,
  slug: string,
) {
  const row = await forTenant(env, tenantId)
    .prepare(
      "SELECT id, logo_type, logo_v, pin_hash FROM clients WHERE tenant_id = ?2 AND slug = ?1 COLLATE NOCASE",
    )
    .bind(slug, tenantId)
    .first<{ id: string; pin_hash: string | null } & Pointer>();
  const asked = new URL(request.url).searchParams.getAll("v");
  if (
    !row?.logo_v ||
    asked.length !== 1 ||
    asked[0] !== row.logo_v ||
    !(LOGO_TYPES as readonly string[]).includes(row.logo_type ?? "")
  )
    return null;
  return { ...row, logo_v: row.logo_v, logo_type: row.logo_type as LogoType };
}

/**
 * Public resource: GET /brand/client-logo/:client?v=<token>. The token must
 * equal the stored one: without it, with a stale one, or for any other slug
 * the answer is the same 404 (also for a slug of another tenant), so the route cannot be used to find out which
 * clients have a logo. With a client PIN the URL also needs an unlocked visitor
 * (`unlockedForClient`), else the same 404: a URL learned before the PIN was set
 * stops working for a locked visitor.
 */
export async function serveClientLogo(
  request: Request,
  env: LogoEnv & AccessEnv,
  tenantId: string,
  slug: string | undefined,
): Promise<Response> {
  if (!slug || !isAllowedSlug(slug.toLowerCase())) return logoNotFound();
  const row = await findServableRow(request, env, tenantId, slug);
  if (!row) return logoNotFound();
  const gated = row.pin_hash !== null;
  if (
    gated &&
    !(await unlockedForClient(
      request,
      { id: row.id, pinHash: row.pin_hash! },
      env,
      tenantId,
    ))
  )
    return logoNotFound();
  const logoV = row.logo_v;
  const obj = await readFirst(
    env.CACHE,
    readKeys(tenantId, nameOf(row.id, logoV)),
    (o) => o.customMetadata?.v === logoV,
  );
  if (!obj) return logoNotFound();
  return logoResponse(
    obj,
    row.logo_type,
    gated ? GATED_LOGO_CACHE : CLIENT_LOGO_CACHE,
  );
}
