import { ClientError } from "./clients";
import { LOGO_TYPES, validateLogo } from "./logo";
import { logoNotFound, logoResponse } from "./logo-response";
import type { LogoCheck, LogoType } from "./logo";
import { isAllowedSlug } from "./slug";

/**
 * One logo per client (T6.61), stored like the studio logo: the object in R2
 * under a versioned key, the pointer (validated type + version) on the client
 * row. The key is `brand/client-logo-<client id>-<v>`: the id comes from D1 and
 * `v` is a server-made random token, nothing from user input.
 */
export const CLIENT_LOGO_R2_PREFIX = "brand/client-logo-";
const r2KeyOf = (clientId: string, v: string) =>
  `${CLIENT_LOGO_R2_PREFIX}${clientId}-${v}`;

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
  clientId: string,
): Promise<Pointer | null> {
  return env.DB.prepare("SELECT logo_type, logo_v FROM clients WHERE id = ?1")
    .bind(clientId)
    .first<Pointer>();
}

/**
 * Validates (same rules and limits as the studio logo), then stores: put the
 * new object, write the pointer (the commit point), then delete the old object
 * best-effort. A refused file changes nothing; an unknown client is notFound
 * and leaves no object behind.
 */
export async function saveClientLogo(
  env: LogoEnv,
  clientId: string,
  bytes: Uint8Array<ArrayBuffer>,
): Promise<LogoCheck> {
  const check = validateLogo(bytes);
  if (!check.ok) return check;
  const previous = await readPointer(env, clientId);
  if (!previous) throw new ClientError("notFound");
  const v = newVersion();
  const key = r2KeyOf(clientId, v);
  await env.CACHE.put(key, bytes, {
    httpMetadata: { contentType: check.type },
    customMetadata: { v },
  });
  try {
    const res = await env.DB.prepare(
      "UPDATE clients SET logo_type = ?1, logo_v = ?2 WHERE id = ?3",
    )
      .bind(check.type, v, clientId)
      .run();
    if (!res.meta.changes) throw new ClientError("notFound");
  } catch (err) {
    // Not committed: the old pointer and its object are untouched.
    await env.CACHE.delete(key).catch(() => {});
    throw err;
  }
  if (previous.logo_v)
    await env.CACHE.delete(r2KeyOf(clientId, previous.logo_v)).catch(() => {});
  return check;
}

/**
 * "Quitar logo": clears the pointer first, then deletes the object. False when
 * the client does not exist; removing a logo that is not there is a success.
 */
export async function removeClientLogo(
  env: LogoEnv,
  clientId: string,
): Promise<boolean> {
  const previous = await readPointer(env, clientId);
  if (!previous) return false;
  await env.DB.prepare(
    "UPDATE clients SET logo_type = NULL, logo_v = NULL WHERE id = ?1",
  )
    .bind(clientId)
    .run();
  if (previous.logo_v)
    await env.CACHE.delete(r2KeyOf(clientId, previous.logo_v)).catch(() => {});
  return true;
}

/**
 * Deleting a client: removes the stored object (the row goes with the client).
 * Errors propagate so the admin sees the failure and nothing is half-deleted
 * (the row still names the object, so a retry finds it).
 */
export async function deleteClientLogoObject(
  env: LogoEnv,
  clientId: string,
): Promise<void> {
  const p = await readPointer(env, clientId);
  if (p?.logo_v) await env.CACHE.delete(r2KeyOf(clientId, p.logo_v));
}

/** Private: a capability URL (needs the token), so no shared cache should keep it. */
const CLIENT_LOGO_CACHE = "private, max-age=31536000, immutable";

/**
 * Public resource: GET /brand/client-logo/:client?v=<token>. The token must
 * equal the stored one: without it, with a stale one, or for any other slug
 * the answer is the same 404, so the route cannot be used to find out which
 * clients have a logo (nor to read it past a client PIN).
 */
export async function serveClientLogo(
  request: Request,
  slug: string | undefined,
  env: LogoEnv,
): Promise<Response> {
  if (!slug || !isAllowedSlug(slug.toLowerCase())) return logoNotFound();
  const row = await env.DB.prepare(
    "SELECT id, logo_type, logo_v FROM clients WHERE slug = ?1 COLLATE NOCASE",
  )
    .bind(slug)
    .first<{ id: string } & Pointer>();
  const asked = new URL(request.url).searchParams.getAll("v");
  if (
    !row?.logo_v ||
    asked.length !== 1 ||
    asked[0] !== row.logo_v ||
    !(LOGO_TYPES as readonly string[]).includes(row.logo_type ?? "")
  )
    return logoNotFound();
  const obj = await env.CACHE.get(r2KeyOf(row.id, row.logo_v));
  if (!obj || obj.customMetadata?.v !== row.logo_v) return logoNotFound();
  return logoResponse(obj, row.logo_type as LogoType, CLIENT_LOGO_CACHE);
}
