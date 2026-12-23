import { and, asc, desc, eq, getTableColumns, or, sql } from "drizzle-orm";
import { schema } from "../../db";
import type { GalleryMode } from "../constants";
import { clientOf, inTenant } from "./admin-galleries/scope";
import { slugIs, type RowRef } from "./tenant-scope";
import { CONTROL_RE } from "./admin-galleries/actions/shared";
import { clientLogoKey, purgeClientLogoObject } from "./client-logo";
import { isAllowedSlug, uniqueSlug } from "./slug";
import {
  SLUG_TAKEN_TRIGGER_MESSAGE,
  allSlugs,
  slugInUseInTenant,
} from "./slug-namespace";
import { forTenant } from "./tenant-db";

export const CLIENT_NAME_MAX = 120;

export type ClientErrorCode =
  "slugTaken" | "invalidSlug" | "invalidName" | "notFound";

export class ClientError extends Error {
  constructor(readonly code: ClientErrorCode) {
    super(code);
    this.name = "ClientError";
  }
}

export type ClientRow = typeof schema.clients.$inferSelect;
export type ClientListRow = ClientRow & { albumCount: number };

export interface ClientInput {
  name: string;
  /** Default: generated from the name (uniqueClientSlug). */
  slug?: string;
  defaultMode?: GalleryMode;
  defaultShowOnHome?: boolean;
  pageEnabled?: boolean;
}

// Invisible format characters (\p{Cf}) are dropped, except ZWJ/ZWNJ (emoji
// sequences, Persian/Indic shaping) and the RTL/LTR marks that RTL names need.
const KEEP_INVISIBLE = new Set([0x200c, 0x200d, 0x200e, 0x200f]);
const INVISIBLE_RE = /[\p{Cf}\u2800\u3164\uFFA0]/gu;
const stripInvisible = (s: string) =>
  s.replace(INVISIBLE_RE, (c) =>
    KEEP_INVISIBLE.has(c.codePointAt(0)!) ? c : "",
  );
const VISIBLE_RE = /[\p{L}\p{N}\p{P}\p{S}]/u;

function cleanName(raw: string): string {
  const name = stripInvisible(raw).trim();
  if (
    !name ||
    name.length > CLIENT_NAME_MAX ||
    CONTROL_RE.test(name) ||
    !VISIBLE_RE.test(name)
  )
    throw new ClientError("invalidName");
  return name;
}

function cleanSlug(raw: string): string {
  const slug = raw.trim().toLowerCase();
  if (!isAllowedSlug(slug)) throw new ClientError("invalidSlug");
  return slug;
}

/** Slug for `name` that is not reserved and not used by any client or gallery of the tenant. */
export async function uniqueClientSlug(
  env: Env,
  tenantId: string,
  name: string,
) {
  return uniqueSlug(name, await allSlugs(env, tenantId));
}

/** The messages of an error and its causes (drizzle wraps the driver error). */
function messages(err: unknown): string[] {
  const out: string[] = [];
  for (let e = err, i = 0; e != null && i < 8; i++) {
    out.push(String(e instanceof Error ? e.message : e));
    e = e instanceof Error ? e.cause : undefined;
  }
  return out;
}

/**
 * Maps the DB's slug errors (unique index, namespace trigger) to slugTaken;
 * any other failure (a foreign key, a CHECK, an outage) is not a taken slug.
 */
function rethrow(err: unknown): never {
  if (
    messages(err).some(
      (m) =>
        /UNIQUE constraint failed/i.test(m) ||
        m.includes(SLUG_TAKEN_TRIGGER_MESSAGE),
    )
  )
    throw new ClientError("slugTaken");
  throw err;
}

/**
 * One client by id, or by the segment of its admin address: the slug, else the
 * id (old addresses). A slug wins over another client's id.
 */
export async function getClient(
  env: Env,
  tenantId: string,
  ref: RowRef,
): Promise<ClientRow | null> {
  const query = forTenant(env, tenantId).db.select().from(schema.clients);
  if (typeof ref === "string")
    return (await query.where(clientOf(tenantId, ref)))[0] ?? null;
  const bySlug = slugIs(schema.clients.slug, ref.slug);
  const rows = await query
    .where(
      and(
        inTenant(schema.clients, tenantId),
        or(bySlug, eq(schema.clients.id, ref.slug)),
      ),
    )
    .orderBy(desc(bySlug))
    .limit(1);
  return rows[0] ?? null;
}

/** All clients of the tenant by name with their album count: one query. */
export async function listClients(
  env: Env,
  tenantId: string,
): Promise<ClientListRow[]> {
  return forTenant(env, tenantId)
    .db.select({
      ...getTableColumns(schema.clients),
      albumCount: sql<number>`(SELECT COUNT(*) FROM galleries AS a WHERE a.client_id = clients.id AND a.tenant_id = clients.tenant_id)`,
    })
    .from(schema.clients)
    .where(inTenant(schema.clients, tenantId))
    .orderBy(
      asc(sql`${schema.clients.name} COLLATE NOCASE`),
      asc(schema.clients.slug),
    );
}

export async function createClient(
  env: Env,
  tenantId: string,
  input: ClientInput,
): Promise<ClientRow> {
  const name = cleanName(input.name);
  const explicit = input.slug !== undefined;
  const slug = explicit
    ? cleanSlug(input.slug!)
    : await uniqueClientSlug(env, tenantId, name);
  if (explicit && (await slugInUseInTenant(env, tenantId, slug)))
    throw new ClientError("slugTaken");
  try {
    const rows = await forTenant(env, tenantId)
      .db.insert(schema.clients)
      .values({
        tenantId,
        slug,
        name,
        ...(input.defaultMode && { defaultMode: input.defaultMode }),
        ...(input.defaultShowOnHome !== undefined && {
          defaultShowOnHome: input.defaultShowOnHome,
        }),
        ...(input.pageEnabled !== undefined && {
          pageEnabled: input.pageEnabled,
        }),
      })
      .returning();
    return rows[0]!;
  } catch (err) {
    return rethrow(err);
  }
}

export type ClientPatch = Partial<Omit<ClientInput, "slug">> & {
  slug?: string;
};

export async function updateClient(
  env: Env,
  tenantId: string,
  id: string,
  patch: ClientPatch,
): Promise<ClientRow> {
  const set: Partial<typeof schema.clients.$inferInsert> = {};
  if (patch.name !== undefined) set.name = cleanName(patch.name);
  if (patch.slug !== undefined) set.slug = cleanSlug(patch.slug);
  if (patch.defaultMode !== undefined) set.defaultMode = patch.defaultMode;
  if (patch.defaultShowOnHome !== undefined)
    set.defaultShowOnHome = patch.defaultShowOnHome;
  if (patch.pageEnabled !== undefined) set.pageEnabled = patch.pageEnabled;
  const current = await getClient(env, tenantId, id);
  if (!current) throw new ClientError("notFound");
  if (
    set.slug &&
    set.slug !== current.slug &&
    (await slugInUseInTenant(env, tenantId, set.slug, { clientId: id }))
  )
    throw new ClientError("slugTaken");
  if (!Object.keys(set).length) return current;
  try {
    const rows = await forTenant(env, tenantId)
      .db.update(schema.clients)
      .set(set)
      .where(clientOf(tenantId, id))
      .returning();
    if (!rows[0]) throw new ClientError("notFound");
    return rows[0];
  } catch (err) {
    if (err instanceof ClientError) throw err;
    return rethrow(err);
  }
}

/**
 * Deletes the client; its albums are kept and become unassigned, and its logo
 * object is deleted after the rows, best effort (T6.61: an R2 outage never
 * blocks the delete). One batch (2 statements, 2 bound parameters each): the FK
 * would do the same, the explicit UPDATE keeps it independent of the
 * foreign_keys pragma. Both statements name the tenant: an id of another
 * tenant is notFound and changes nothing (the batch does not roll back on 0
 * changes, so the UPDATE must not match either).
 */
export async function deleteClient(
  env: Env,
  tenantId: string,
  id: string,
): Promise<void> {
  const logoKey = await clientLogoKey(env, tenantId, id);
  const tdb = forTenant(env, tenantId);
  const [, del] = await tdb.batch([
    tdb
      .prepare(
        "UPDATE galleries SET client_id = NULL WHERE client_id = ?1 AND tenant_id = ?2",
      )
      .bind(id, tenantId),
    tdb
      .prepare("DELETE FROM clients WHERE id = ?1 AND tenant_id = ?2")
      .bind(id, tenantId),
  ]);
  if (!del!.meta.changes) throw new ClientError("notFound");
  await purgeClientLogoObject(env, tenantId, logoKey);
}

/** Sets only `galleries.client_id`; unknown album or client (of this tenant) is notFound. */
export async function assignAlbum(
  env: Env,
  tenantId: string,
  galleryId: string,
  clientId: string,
): Promise<void> {
  // One statement: a client deleted between a check and the UPDATE is notFound, not an FK error.
  const res = await forTenant(env, tenantId)
    .prepare(
      "UPDATE galleries SET client_id = ?1 WHERE id = ?2 AND tenant_id = ?3 AND EXISTS (SELECT 1 FROM clients WHERE id = ?1 AND tenant_id = ?3)",
    )
    .bind(clientId, galleryId, tenantId)
    .run();
  if (!res.meta.changes) throw new ClientError("notFound");
}

export async function unassignAlbum(
  env: Env,
  tenantId: string,
  galleryId: string,
): Promise<void> {
  const res = await forTenant(env, tenantId)
    .prepare(
      "UPDATE galleries SET client_id = NULL WHERE id = ?1 AND tenant_id = ?2",
    )
    .bind(galleryId, tenantId)
    .run();
  if (!res.meta.changes) throw new ClientError("notFound");
}
