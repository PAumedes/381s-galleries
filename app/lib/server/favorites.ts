import { and, eq, sql } from "drizzle-orm";
import { photoVisible, schema } from "../../db";
import { updateSession } from "./auth";
import { newId } from "./crypto";
import { EMAIL_RE } from "../email";
import {
  ANON_DOMAIN,
  clientIpHash,
  crossSite,
  findGallery,
  isAnon,
  openGallery,
  requireVisitor,
  type AccessEnv,
  type GalleryRow,
  type VisitorRow,
} from "./access";
import { approvalsField } from "./approvals-list";
import { jsonReply } from "./http";
import { hit, type RateRule } from "./rate-limit";
import { forTenant, type TenantDb } from "./tenant-db";
import { inTenant } from "./tenant-scope";

export type FavEnv = AccessEnv;

export const FAVORITES_MAX = 2000;
export const VISITOR_MAX_PER_WINDOW = 30;
export const ANON_MAX_PER_WINDOW = 20; // per IP+gallery per 10 min; venues share Wi-Fi, each device needs one
export const VISITOR_WINDOW_MS = 10 * 60 * 1000;
/** Anonymous visitors created per IP+gallery. */
export const ANON_RATE: RateRule = {
  scope: "anon",
  max: ANON_MAX_PER_WINDOW,
  windowMs: VISITOR_WINDOW_MS,
};
/** Email-gate visitors created per IP+gallery. */
const VISITOR_RATE: RateRule = {
  scope: "visitor",
  max: VISITOR_MAX_PER_WINDOW,
  windowMs: VISITOR_WINDOW_MS,
};
export const DEFAULT_LIST = "Favoritos";
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f]/g;

const reply = jsonReply;
const notFound = () => reply({ error: "not_found" }, 404);
const bad = () => reply({ error: "bad_request" }, 400);

export function normalizeEmail(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const e = v.trim().toLowerCase();
  if (e.length > 254 || !EMAIL_RE.test(e)) return null;
  if (e.split("@")[0].length > 64) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f-\u009f]/.test(e)) return null;
  if (e.endsWith(ANON_DOMAIN)) return null;
  return e;
}

function cleanName(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const n = v.replace(CONTROL_RE, "").trim().slice(0, 80);
  return n || null;
}

export async function readJson(
  request: Request,
): Promise<Record<string, unknown> | null> {
  try {
    const v = await request.json();
    return v && typeof v === "object" && !Array.isArray(v)
      ? (v as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** Gallery by slug through the shared gate (available + PIN session). */
export async function openBySlug(
  request: Request,
  slug: string,
  env: FavEnv,
  tenantId: string,
) {
  return openGallery(
    request,
    await findGallery(env, tenantId, slug),
    env,
    tenantId,
  );
}

/**
 * The visitor's visible favourites (default list, visible photos only), as
 * `{ id }` rows. Shared by the list endpoint and the favourites cap so both
 * count exactly the same set. Callers add ordering.
 */
export function visibleFavoritesQuery(
  db: TenantDb["db"],
  tenantId: string,
  visitorId: string,
  galleryId: string,
) {
  return db
    .select({ id: schema.favorites.photoId })
    .from(schema.favorites)
    .innerJoin(
      schema.photos,
      and(
        eq(schema.photos.galleryId, schema.favorites.galleryId),
        eq(schema.photos.id, schema.favorites.photoId),
        inTenant(schema.photos, tenantId),
      ),
    )
    .where(
      and(
        inTenant(schema.favorites, tenantId),
        eq(schema.favorites.visitorId, visitorId),
        eq(schema.favorites.galleryId, galleryId),
        eq(schema.favorites.listName, DEFAULT_LIST),
        photoVisible,
      ),
    );
}

/**
 * Anonymous visitor for a gallery without an email gate (favourites, downloads):
 * per IP+gallery limiter (`anon:`), then a synthetic `anon-<uuid>@anon.invalid`
 * visitor and the session cookie. Null when rate limited / no client IP.
 */
export async function createAnonVisitor(
  request: Request,
  env: FavEnv,
  tenantId: string,
  g: GalleryRow,
): Promise<{ visitor: VisitorRow; cookie: string } | null> {
  // Validate the tenant before anything is written (the rate-limit row below).
  const db = forTenant(env, tenantId).db;
  const ipHash = await clientIpHash(request, env, { prefix64: true });
  if (!ipHash) return null;
  if (!(await hit(env, tenantId, ANON_RATE, `${ipHash}:${g.id}`))) return null;
  const id = newId();
  await db.insert(schema.visitors).values({
    id,
    tenantId,
    galleryId: g.id,
    email: `anon-${crypto.randomUUID()}${ANON_DOMAIN}`,
    name: null,
  });
  const [visitor] = await db
    .select()
    .from(schema.visitors)
    .where(
      and(inTenant(schema.visitors, tenantId), eq(schema.visitors.id, id)),
    );
  return {
    visitor,
    cookie: await updateSession(request, g, { visitorId: id }, env, tenantId),
  };
}

export async function handleVisitor(
  request: Request,
  slug: string,
  env: FavEnv,
  tenantId: string,
): Promise<Response> {
  if (crossSite(request)) return reply({ error: "forbidden" }, 403);
  const open = await openBySlug(request, slug, env, tenantId);
  if (!open) return notFound();
  const { g } = open;

  const body = await readJson(request);
  const email = normalizeEmail(body?.email);
  if (!body || !email) return bad();
  const name = cleanName(body.name);

  const db = forTenant(env, tenantId).db;
  // Per-device visitors (PLAN 5.4): a session never binds to a visitor row it
  // did not create, so typing someone else's email reveals nothing. A session
  // that already has a visitor just updates it.
  const { visitor: current } = await requireVisitor(
    env,
    tenantId,
    g,
    open.session,
  );
  if (current) {
    await db
      .update(schema.visitors)
      .set(name ? { email, name } : { email })
      .where(
        and(
          inTenant(schema.visitors, tenantId),
          eq(schema.visitors.id, current.id),
          eq(schema.visitors.galleryId, g.id),
        ),
      );
    return reply({ ok: true });
  }

  const ipHash = await clientIpHash(request, env, { prefix64: true });
  if (!ipHash) return reply({ error: "rate_limited" }, 429);
  if (!(await hit(env, tenantId, VISITOR_RATE, `${ipHash}:${g.id}`)))
    return reply({ error: "rate_limited" }, 429);
  const id = newId();
  await db
    .insert(schema.visitors)
    .values({ id, tenantId, galleryId: g.id, email, name });
  const cookie = await updateSession(
    request,
    g,
    { visitorId: id },
    env,
    tenantId,
  );
  return reply({ ok: true }, 200, cookie);
}

export async function handleListFavorites(
  request: Request,
  slug: string,
  env: FavEnv,
  tenantId: string,
): Promise<Response> {
  const open = await openBySlug(request, slug, env, tenantId);
  if (!open) return notFound();
  const { g, session } = open;
  const { visitor: v } = await requireVisitor(env, tenantId, g, session);
  if (!v)
    return reply({
      visitor: null,
      favorites: [],
      ...(await approvalsField(env, tenantId, g, null)),
    });
  const rows = await visibleFavoritesQuery(
    forTenant(env, tenantId).db,
    tenantId,
    v.id,
    g.id,
  ).orderBy(schema.favorites.createdAt);
  return reply({
    visitor: isAnon(v.email) ? null : { email: v.email, name: v.name },
    favorites: rows.map((r) => r.id),
    ...(await approvalsField(env, tenantId, g, v.id)),
  });
}

/** The `{ photoId, on }` of a set-favorite request, or null when malformed. */
function parseSetFavorite(body: Record<string, unknown> | null) {
  const photoId = body?.photoId;
  const on = body?.on;
  if (
    typeof photoId !== "string" ||
    photoId.length === 0 ||
    photoId.length > 128 ||
    typeof on !== "boolean"
  ) {
    return null;
  }
  return { photoId, on };
}

async function removeFavorite(
  env: FavEnv,
  tenantId: string,
  g: GalleryRow,
  visitor: VisitorRow,
  photoId: string,
) {
  await forTenant(env, tenantId)
    .prepare(
      "DELETE FROM favorites WHERE tenant_id = ?1 AND visitor_id = ?2 AND photo_id = ?3 AND gallery_id = ?4 AND list_name = ?5",
    )
    .bind(tenantId, visitor.id, photoId, g.id, DEFAULT_LIST)
    .run();
}

/** Adds a favorite for a visitor, enforcing FAVORITES_MAX in the same statement. Returns false at the limit. */
async function insertFavorite(
  env: FavEnv,
  tenantId: string,
  g: GalleryRow,
  visitor: VisitorRow,
  photoId: string,
) {
  const tdb = forTenant(env, tenantId);
  const db = tdb.db;
  const res = await db.run(
    sql`INSERT OR IGNORE INTO favorites (tenant_id, gallery_id, visitor_id, photo_id, list_name)
     SELECT ${tenantId}, ${g.id}, ${visitor.id}, ${photoId}, ${DEFAULT_LIST}
     WHERE (SELECT COUNT(*) FROM (${visibleFavoritesQuery(db, tenantId, visitor.id, g.id)})) < ${FAVORITES_MAX}`,
  );
  if (res.meta.changes !== 0) return true;
  const exists = await tdb
    .prepare(
      "SELECT 1 AS x FROM favorites WHERE tenant_id = ?1 AND visitor_id = ?2 AND photo_id = ?3 AND list_name = ?4",
    )
    .bind(tenantId, visitor.id, photoId, DEFAULT_LIST)
    .first();
  return !!exists;
}

export async function handleSetFavorite(
  request: Request,
  slug: string,
  env: FavEnv,
  tenantId: string,
): Promise<Response> {
  if (crossSite(request)) return reply({ error: "forbidden" }, 403);
  const open = await openBySlug(request, slug, env, tenantId);
  if (!open) return notFound();
  const { g, session } = open;

  const req = parseSetFavorite(await readJson(request));
  if (!req) return bad();
  const { photoId, on } = req;

  const gate = await requireVisitor(env, tenantId, g, session);
  if (gate.error) return reply({ error: gate.error }, 403);
  let v = gate.visitor;
  if (!v && !on) return reply({ ok: true }); // nothing to remove
  if (!on && v) {
    await removeFavorite(env, tenantId, g, v, photoId);
    return reply({ ok: true });
  }

  const [photo] = await forTenant(env, tenantId)
    .db.select({ id: schema.photos.id })
    .from(schema.photos)
    .where(
      and(
        inTenant(schema.photos, tenantId),
        eq(schema.photos.id, photoId),
        eq(schema.photos.galleryId, g.id),
        photoVisible,
      ),
    );
  if (!photo) return notFound();

  let cookie: string | undefined;
  if (!v) {
    const anon = await createAnonVisitor(request, env, tenantId, g);
    if (!anon) return reply({ error: "rate_limited" }, 429);
    v = anon.visitor;
    cookie = anon.cookie;
  }
  if (!(await insertFavorite(env, tenantId, g, v, photo.id)))
    return reply({ error: "limit" }, 409, cookie);
  return reply({ ok: true }, 200, cookie);
}
