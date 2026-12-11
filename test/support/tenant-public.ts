/**
 * Two tenants with the SAME slugs on both sides (T7.2e): every public route is
 * tried as tenant A (#1) and as tenant B, and a leaked read or write shows up
 * because the other side holds a look-alike row. Ids are readable and carry the
 * side (`-a` / `-b`); `S` returns every id of one side.
 */
import { env } from "cloudflare:workers";
import { RouterContextProvider } from "react-router";
import { getDb, schema } from "../../app/db";
import { TENANT_1_ID } from "../../app/lib/constants";
import { executionContext, tenantContext } from "../../app/lib/server/context";
import { hashPin } from "../../app/lib/server/crypto";

export const T1 = TENANT_1_ID;
export const T2 = "00000000-0000-4000-8000-000000000002";
export type Side = "a" | "b";
export const TENANT_OF: Record<Side, string> = { a: T1, b: T2 };
export const PIN_OF: Record<Side, string> = { a: "1111", b: "2222" };
export const ORIGIN = "https://gallery.381studios.ar";

export const ensureTenantB = () =>
  env.DB.prepare(
    "INSERT OR IGNORE INTO tenants (id, subdomain, name, timezone, locale) VALUES (?1, 'dos', 'Dos', 'UTC', 'es')",
  )
    .bind(T2)
    .run();

/** The tenant of a request, as `workers/app.ts` sets it (plus a no-op `waitUntil`). */
export function ctxOf(tenantId: string | null) {
  const c = new RouterContextProvider();
  if (tenantId !== null) c.set(tenantContext, { id: tenantId } as never);
  c.set(executionContext, {
    waitUntil() {},
    passThroughException() {},
  } as never);
  return c;
}

/** Every id of one side. */
export const S = (s: Side) => ({
  tenant: TENANT_OF[s],
  pin: PIN_OF[s],
  clientAcme: `c-acme-${s}`,
  clientVault: `c-vault-${s}`,
  boda: `g-boda-${s}`,
  privada: `g-privada-${s}`,
  boveda: `g-boveda-${s}`,
  vers: `g-vers-${s}`,
  solo: `g-solo-${s}`,
  soloSlug: `solo-${s}`,
  bodaP1: `p-boda-${s}-1`,
  bodaP2: `p-boda-${s}-2`,
  privadaP1: `p-privada-${s}-1`,
  bovedaP1: `p-boveda-${s}-1`,
  soloP1: `p-solo-${s}-1`,
  versP: `p-vers-${s}`,
  visitor: `v-boda-${s}`,
  visitorV: `v-vers-${s}`,
  round: `round-vers-${s}`,
});

const mod = (n: number) =>
  JSON.stringify({
    highres: `2026-03-0${n}T00:00:01Z`,
    web: `2026-03-0${n}T00:00:02Z`,
    thumb: `2026-03-0${n}T00:00:03Z`,
    wm: `2026-03-0${n}T00:00:04Z`,
    thumbWm: `2026-03-0${n}T00:00:05Z`,
  });
const files = (tag: string, n: number) => ({
  driveHighresId: `HI-${tag}-v${n}`,
  driveWebId: `WEB-${tag}-v${n}`,
  driveThumbId: `TH-${tag}-v${n}`,
  driveWmId: `WM-${tag}-v${n}`,
  driveThumbWmId: `TWM-${tag}-v${n}`,
});

let hashes: Record<Side, string> | undefined;
async function pinHashes() {
  hashes ??= {
    a: await hashPin(PIN_OF.a),
    b: await hashPin(PIN_OF.b),
  };
  return hashes;
}

/** Tables the seed fills, children first. */
export const TABLES = [
  "photo_approvals",
  "favorites",
  "gallery_views",
  "downloads",
  "visitors",
  "photo_versions",
  "delivery_rounds",
  "photos",
  "galleries",
  "clients",
  "rate_limits",
  "settings",
];

export async function seedSide(s: Side) {
  const db = getDb(env);
  const i = S(s);
  const t = i.tenant;
  const pin = (await pinHashes())[s];
  const N = s.toUpperCase();
  await db.insert(schema.clients).values([
    {
      id: i.clientAcme,
      tenantId: t,
      slug: "acme",
      name: `Acme ${N}`,
      pageEnabled: true,
    },
    {
      id: i.clientVault,
      tenantId: t,
      slug: "vault",
      name: `Vault ${N}`,
      pageEnabled: true,
      pinHash: pin,
      pinEpoch: 3,
    },
  ]);
  const gal = (
    id: string,
    slug: string,
    title: string,
    over: Partial<typeof schema.galleries.$inferInsert> = {},
  ) => ({
    id,
    tenantId: t,
    driveFolderId: `folder-${id}`,
    slug,
    title,
    status: "published" as const,
    showOnHome: true,
    ...over,
  });
  for (const g of [
    // A's boda belongs to the client "acme"; B's has no client (same slug).
    gal(i.boda, "boda", `Boda ${N}`, {
      clientId: s === "a" ? i.clientAcme : null,
      eventDate: "2026-01-02",
    }),
    gal(i.privada, "privada", `Privada ${N}`, {
      pinHash: pin,
      showOnHome: false,
    }),
    gal(i.boveda, "boveda", `Boveda ${N}`, { clientId: i.clientVault }),
    gal(i.vers, "versionada", `Versionada ${N}`, {
      clientId: i.clientAcme,
      versioning: true,
      mode: "delivery",
    }),
    gal(i.solo, i.soloSlug, `Solo ${N}`),
  ])
    await db.insert(schema.galleries).values(g);
  const photo = (id: string, galleryId: string, sort: number) => ({
    id,
    tenantId: t,
    galleryId,
    baseName: `img-${sort}`,
    sort,
    ...files(id, 1),
    variantVersions: mod(1),
    width: 3000,
    height: 2000,
  });
  for (const p of [
    photo(i.bodaP1, i.boda, 1),
    photo(i.bodaP2, i.boda, 2),
    photo(i.privadaP1, i.privada, 1),
    photo(i.bovedaP1, i.boveda, 1),
    photo(i.soloP1, i.solo, 1),
    photo(i.versP, i.vers, 1),
  ])
    await db.insert(schema.photos).values(p);
  await env.DB.prepare(
    "UPDATE galleries SET cover_photo_id = ?1 WHERE id = ?2 AND tenant_id = ?3",
  )
    .bind(i.bodaP1, i.boda, t)
    .run();
  await db.insert(schema.deliveryRounds).values({
    id: i.round,
    tenantId: t,
    galleryId: i.vers,
    number: 2,
    startedAt: "2026-03-01T00:00:00.000Z",
  });
  for (const v of [
    {
      photoId: i.versP,
      tenantId: t,
      galleryId: i.vers,
      version: 1,
      ...files(i.versP, 1),
      driveVersions: mod(1),
      width: 3000,
      height: 2000,
      firstSeenAt: "2026-02-01T10:00:00.000Z",
    },
    {
      photoId: i.versP,
      tenantId: t,
      galleryId: i.vers,
      version: 2,
      roundId: i.round,
      ...files(i.versP, 2),
      driveVersions: mod(2),
      width: 3000,
      height: 2000,
      firstSeenAt: "2026-02-02T10:00:00.000Z",
    },
  ])
    await db.insert(schema.photoVersions).values(v);
  await db.insert(schema.visitors).values([
    { id: i.visitor, tenantId: t, galleryId: i.boda, email: `v-${s}@x.test` },
    { id: i.visitorV, tenantId: t, galleryId: i.vers, email: `w-${s}@x.test` },
  ]);
  await db.insert(schema.favorites).values({
    tenantId: t,
    galleryId: i.boda,
    visitorId: i.visitor,
    photoId: i.bodaP1,
  });
  await db.insert(schema.photoApprovals).values({
    tenantId: t,
    galleryId: i.vers,
    photoId: i.versP,
    version: 2,
    visitorId: i.visitorV,
  });
}

export async function seedBoth() {
  await seedSide("a");
  await seedSide("b");
}

const all = async (sql: string, ...b: unknown[]) =>
  (
    await env.DB.prepare(sql)
      .bind(...b)
      .all()
  ).results;

/** Everything a tenant owns that the public routes can write (and the rest), as a string. */
export async function snapshotOf(tenant: string) {
  const q = (table: string, order: string) =>
    all(
      `SELECT * FROM ${table} WHERE tenant_id = ?1 ORDER BY ${order}`,
      tenant,
    );
  return JSON.stringify({
    galleries: await q("galleries", "id"),
    clients: await q("clients", "id"),
    photos: await q("photos", "id"),
    versions: await q("photo_versions", "photo_id, version"),
    visitors: await q("visitors", "id"),
    favorites: await q("favorites", "visitor_id, photo_id"),
    approvals: await q("photo_approvals", "photo_id, version, visitor_id"),
    views: await q("gallery_views", "rowid"),
    downloads: await q("downloads", "rowid"),
    settings: await q("settings", "key"),
  });
}

/** `Sec-Fetch-Mode` makes the request look like a browser (views are only logged for those). */
export const browser = (
  path: string,
  init: RequestInit & { ip?: string } = {},
) => {
  const { ip, ...rest } = init;
  const headers = new Headers(rest.headers);
  if (!headers.has("Sec-Fetch-Mode")) headers.set("Sec-Fetch-Mode", "navigate");
  headers.set("CF-Connecting-IP", ip ?? "203.0.113.7");
  return new Request(ORIGIN + path, { ...rest, headers });
};

/** `Set-Cookie` header values of a react-router `data()` / Response result. */
export function cookiesOf(r: unknown): string[] {
  const res = r as {
    init?: { headers?: HeadersInit };
    headers?: Headers;
  };
  const h = res.headers ?? new Headers(res.init?.headers);
  return h.getSetCookie();
}

export const cookieHeader = (setCookies: string[]) =>
  setCookies.map((c) => c.split(";")[0]).join("; ");
