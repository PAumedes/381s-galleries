/* eslint-disable @typescript-eslint/no-explicit-any -- route payloads are untyped JSON here */
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "../app/db";
import {
  gallerySessionCookie,
  pinFingerprint,
  readGallerySession,
  updateSession,
} from "../app/lib/server/auth";
import {
  backCookie,
  readBackPage,
} from "../app/lib/server/back-to-client-cookie";
import {
  clientUnlockCookie,
  clientUnlocked,
} from "../app/lib/server/client-unlock";
import { boundToTenant } from "../app/lib/server/tenant";
import { hashPin, signToken, verifyToken } from "../app/lib/server/crypto";
import {
  clientGateClosed,
  findGallery,
  openGallery,
  pinStep,
  requireVisitor,
} from "../app/lib/server/access";
import { approvalsField } from "../app/lib/server/approvals-list";
import { buildOpenData } from "../app/lib/server/gallery-open-data";
import { galleryAction, galleryLoader } from "../app/lib/server/gallery-route";
import {
  findGalleryWithClient,
  resolveGallery,
} from "../app/lib/server/gallery-resolve";
import { insertViewOnce } from "../app/lib/server/gallery-views";
import { loadGallery, unlockGallery } from "../app/lib/server/gallery";
import { handleBulk, handleDownloadTokens } from "../app/lib/server/downloads";
import {
  FAVORITES_MAX,
  visibleFavoritesQuery,
} from "../app/lib/server/favorites";
import { HOME_CAP, loadClientTiles, loadHome } from "../app/lib/server/home";
import { loadClientPage } from "../app/lib/server/client-page";
import { handleManifest } from "../app/lib/server/manifest";
import {
  latestOf,
  loadGalleryVersions,
  loadVersionsOf,
  servedPhoto,
} from "../app/lib/server/photo-versions";
import { serveImage } from "../app/lib/server/images";
import type { DriveClient } from "../app/lib/server/drive-types";
import { loader as homeLoader } from "../app/routes/home";
import { loader as imgLoader } from "../app/routes/img.$photoId.$variant";
import { loader as manifestLoader } from "../app/routes/api.g.$slug.manifest";
import { action as approvalAction } from "../app/routes/api.g.$slug.approvals";
import {
  action as favAction,
  loader as favLoader,
} from "../app/routes/api.g.$slug.favorites";
import { action as visitorAction } from "../app/routes/api.g.$slug.visitor";
import { previewData } from "../app/routes/admin.g.$id.preview";
import golden from "./golden/public-tenant1.txt?raw";
import { clearCache } from "./support/cache";
import { migrateDb, resetTables } from "./support/d1";
import {
  cookieShapes,
  publicPayloads,
  sessionFor,
} from "./support/public-payloads";
import {
  S,
  T1,
  T2,
  TABLES,
  TENANT_OF,
  browser,
  cookieHeader,
  cookiesOf,
  ctxOf,
  ensureTenantB,
  seedBoth,
  snapshotOf,
  type Side,
} from "./support/tenant-public";

/**
 * T7.2e isolation: the public routes and visitor data with TWO tenants that
 * hold look-alike rows (same slugs, a PIN gallery each, a versioned album,
 * favorites and approvals on both sides). A visitor on B's host must neither
 * read nor write anything of A, and A's signed cookies mean nothing on B.
 */
const e = env as Env;
const db = getDb(env);
const A = S("a");
const B = S("b");
const SIDES: Side[] = ["a", "b"];
const other = (s: Side): Side => (s === "a" ? "b" : "a");

beforeAll(async () => {
  await migrateDb();
  // The T7.2z end state (see PLAN T7.2a): one rate_limits / settings key per tenant.
  await env.DB.prepare("DROP INDEX IF EXISTS settings_key_idx").run();
  await env.DB.prepare("DROP INDEX IF EXISTS rate_limits_key_idx").run();
  await ensureTenantB();
});
beforeEach(async () => {
  await resetTables(...TABLES);
  await clearCache();
  await seedBoth();
});

type Loaded = { data: Record<string, any>; init?: ResponseInit };
const load = async (side: Side, path: string, album: string, client?: string) =>
  (await galleryLoader(
    { request: browser(path), context: ctxOf(TENANT_OF[side]) } as never,
    client ? { client, album } : { album },
    e,
  )) as unknown as Loaded & Response;
const redirectTarget = (r: Response) =>
  r instanceof Response ? r.headers.get("location") : null;
const statusOf = (r: Loaded & Response) =>
  r instanceof Response ? r.status : (r.init?.status ?? 200);

const json = async (r: Response) => r.json() as Promise<any>;

describe("T7.2e golden: tenant #1 next to a look-alike tenant", () => {
  it("tenant #1's public surface is byte-identical with tenant B's data present", async () => {
    const out = await publicPayloads("a", T1);
    expect(JSON.stringify(out, null, 2)).toBe(golden.trimEnd());
  });

  it("tenant B sees only its own strings and ids anywhere in its public surface", async () => {
    const outB = JSON.stringify(await publicPayloads("b", T2));
    const markersA = [
      ...Object.values(A).filter((v) => v !== T1 && v !== A.pin),
      "Boda A",
      "Acme A",
      "Vault A",
      "Solo A",
      "Privada A",
      "Versionada A",
      "Boveda A",
    ];
    for (const m of markersA) expect(outB).not.toContain(m);
    const outA = JSON.stringify(await publicPayloads("a", T1));
    for (const m of [
      ...Object.values(B).filter((v) => v !== T2 && v !== B.pin),
      "Boda B",
      "Acme B",
      "Solo B",
    ])
      expect(outA).not.toContain(m);
  });

  it("every public response is private or no-store (nothing shared across hosts)", async () => {
    for (const side of SIDES) {
      const out = (await publicPayloads(side, TENANT_OF[side])) as Record<
        string,
        { headers?: Record<string, string> }
      >;
      for (const [name, r] of Object.entries(out)) {
        const cc = r.headers?.["cache-control"];
        if (!r.headers || name === "home") continue;
        expect(cc, name).toMatch(/^(no-store|private)/);
        expect(cc, name).not.toMatch(/public|s-maxage/);
      }
    }
  });
});

describe("T7.2e album pages", () => {
  it.each(SIDES)(
    "%s: the other tenant's album is the plain 404 page (by slug and under its client)",
    async (side) => {
      const o = S(other(side));
      for (const [path, album, client] of [
        [`/${o.soloSlug}`, o.soloSlug, undefined],
        [`/acme/${o.soloSlug}`, o.soloSlug, "acme"],
      ] as const) {
        const r = await load(side, path, album, client);
        expect(statusOf(r), path).toBe(404);
        expect(r.data).toEqual({
          state: "unavailable",
          origin: expect.any(String),
        });
      }
      const own = S(side);
      expect(statusOf(await load(side, `/${own.soloSlug}`, own.soloSlug))).toBe(
        200,
      );
    },
  );

  it.each(SIDES)(
    "%s: the same slug opens its own album with its own photos",
    async (side) => {
      const i = S(side);
      // B's boda has no client; A's is under acme. Open each at its canonical URL.
      const r =
        side === "a"
          ? await load(side, "/acme/boda", "boda", "acme")
          : await load(side, "/boda", "boda");
      expect(statusOf(r)).toBe(200);
      expect(r.data.state).toBe("open");
      expect(r.data.gallery.title).toBe(`Boda ${side.toUpperCase()}`);
      expect(r.data.photos.map((p: { id: string }) => p.id)).toEqual([
        i.bodaP1,
        i.bodaP2,
      ]);
      expect(r.data.gallery.coverPhotoId).toBe(i.bodaP1);
    },
  );

  it("canonical redirects use the tenant's own client slugs", async () => {
    expect(redirectTarget((await load("a", "/boda", "boda")) as never)).toBe(
      "/acme/boda",
    );
    // B's boda has no client: /acme/boda is a redirect to the bare URL.
    expect(
      redirectTarget((await load("b", "/acme/boda", "boda", "acme")) as never),
    ).toBe("/boda");
    expect(statusOf(await load("b", "/boda", "boda"))).toBe(200);
  });

  it("the resolver and the finder look inside the tenant only", async () => {
    expect(await findGallery(e, T2, "solo-a")).toBeUndefined();
    expect((await findGallery(e, T2, "boda"))?.id).toBe(B.boda);
    expect((await findGallery(e, T1, "BODA"))?.id).toBe(A.boda);
    expect(await findGalleryWithClient(e, T2, "solo-a")).toBeUndefined();
    const hitB = await findGalleryWithClient(e, T2, "versionada");
    expect(hitB?.gallery.id).toBe(B.vers);
    expect(hitB?.clientName).toBe("Acme B");
    expect(await resolveGallery(e, T2, { album: "solo-a" })).toEqual({
      kind: "serve",
      hit: undefined,
    });
    const res = await resolveGallery(e, T1, { album: "boda" });
    expect(res).toEqual({ kind: "redirect", path: "/acme/boda" });
    const resB = await resolveGallery(e, T2, { client: "acme", album: "boda" });
    expect(resB).toEqual({ kind: "redirect", path: "/boda" });
  });

  it("loadGallery and unlockGallery take the tenant of the host", async () => {
    const req = browser("/x");
    expect((await loadGallery(req, "solo-a", e, T2)).status).toBe(404);
    expect((await loadGallery(req, "solo-b", e, T2)).status).toBe(200);
    const form = (pin: string) =>
      new Request("https://gallery.381studios.ar/privada", {
        method: "POST",
        headers: { "CF-Connecting-IP": "203.0.113.50" },
        body: new URLSearchParams({ pin }),
      });
    // A's PIN does not open B's album; B's does.
    expect((await unlockGallery(form(A.pin), "privada", e, T2)).status).toBe(
      400,
    );
    expect((await unlockGallery(form(B.pin), "privada", e, T2)).status).toBe(
      303,
    );
    expect((await unlockGallery(form(A.pin), "solo-b", e, T1)).status).toBe(
      404,
    );
  });

  it("buildOpenData of another tenant's row finds no photos and no versions", async () => {
    const [gA] = await db.query.galleries.findMany({
      where: (g, { eq }) => eq(g.id, A.vers),
    });
    const asA = await buildOpenData(e, T1, gA);
    expect(asA.photos).toHaveLength(1);
    const asB = await buildOpenData(e, T2, gA);
    expect(asB.photos).toEqual([]);
    const [gBoda] = await db.query.galleries.findMany({
      where: (g, { eq }) => eq(g.id, A.boda),
    });
    expect((await buildOpenData(e, T2, gBoda)).photos).toEqual([]);
  });
});

describe("T7.2e home and client pages", () => {
  it.each(SIDES)(
    "%s: the home lists only its own albums and covers",
    async (side) => {
      const i = S(side);
      const out = (await homeLoader({
        request: browser("/"),
        context: ctxOf(i.tenant),
      } as never)) as { items: { slug: string; cover: { id: string } }[] };
      const slugs = out.items.map((x) => x.slug).sort();
      expect(slugs).toEqual(["boda", i.soloSlug, "versionada"].sort());
      for (const it of out.items)
        expect(
          it.cover.id.endsWith(`-${side}`) ||
            it.cover.id.endsWith(`-${side}-1`),
        ).toBe(true);
      const direct = await loadHome(e, i.tenant);
      expect(direct.items.map((x) => x.slug).sort()).toEqual(slugs);
    },
  );

  it("the client page lists the tenant's own albums (same client slug on both sides)", async () => {
    const a = await loadClientPage(e, T1, "acme");
    const b = await loadClientPage(e, T2, "acme");
    expect(a?.clientName).toBe("Acme A");
    expect(a?.items.map((x) => x.slug).sort()).toEqual(["boda", "versionada"]);
    expect(b?.clientName).toBe("Acme B");
    expect(b?.items.map((x) => x.slug)).toEqual(["versionada"]);
    expect(b?.items[0].cover?.id).toBe(B.versP);
    const tiles = await loadClientTiles(e, T2, "acme");
    expect(tiles?.clientName).toBe("Acme B");
  });

  it("a client of another tenant does not exist on this host", async () => {
    await env.DB.prepare("UPDATE clients SET slug = 'only-a' WHERE id = ?1")
      .bind(A.clientAcme)
      .run();
    expect(await loadClientPage(e, T1, "only-a")).not.toBeNull();
    expect(await loadClientPage(e, T2, "only-a")).toBeNull();
    expect(await loadClientTiles(e, T2, "only-a")).toBeNull();
    const r = await galleryLoader(
      { request: browser("/only-a"), context: ctxOf(T2) } as never,
      { album: "only-a" },
      e,
    );
    expect(statusOf(r as never)).toBe(404);
  });

  it("the back-to-client link names only the tenant's own client", async () => {
    const r = await galleryLoader(
      {
        request: browser("/acme/versionada", {
          headers: { Referer: `${"https://gallery.381studios.ar"}/acme` },
        }),
        context: ctxOf(T2),
      } as never,
      { client: "acme", album: "versionada" },
      e,
    );
    const d = (r as unknown as Loaded).data;
    expect(d.backToClient).toEqual({ name: "Acme B", href: "/acme" });
    expect(d.clientSlug).toBe("acme");
  });

  it("a gallery whose client row belongs to another tenant never shows that client", async () => {
    // Seed the impossible row (the trigger forbids it) to prove the join checks the tenant too.
    await env.DB.batch([
      env.DB.prepare("DROP TRIGGER galleries_client_tenant_update"),
    ]);
    try {
      await env.DB.prepare("UPDATE galleries SET client_id = ?1 WHERE id = ?2")
        .bind(A.clientVault, B.solo)
        .run();
      const found = await findGallery(e, T2, B.soloSlug);
      expect(found?.clientPinHash).toBeNull();
      expect(found?.clientPinEpoch).toBeNull();
      const hit = await findGalleryWithClient(e, T2, B.soloSlug);
      expect(hit?.clientSlug).toBeNull();
      expect(hit?.gallery.clientPinHash).toBeNull();
      expect(
        (await loadHome(e, T2)).items.find((x) => x.slug === B.soloSlug)
          ?.clientSlug,
      ).toBeUndefined();
      // The PIN of A's client does not gate B's album image either.
      const mock = { ...env, DRIVE_MODE: "mock" } as Env;
      const img = await serveImage(
        new Request(`https://x.test/img/${B.soloP1}/thumb`),
        { photoId: B.soloP1, variant: "thumb" },
        mock,
        { waitUntil() {} } as never,
        { drive: {} as DriveClient, tenantId: T2 },
      );
      expect(img.status).toBe(302);
    } finally {
      await env.DB.prepare(
        "UPDATE galleries SET client_id = NULL WHERE id = ?1",
      )
        .bind(B.solo)
        .run();
      await env.DB.prepare(
        `CREATE TRIGGER galleries_client_tenant_update BEFORE UPDATE OF client_id, tenant_id ON galleries
         WHEN NEW.client_id IS NOT NULL
          AND EXISTS (SELECT 1 FROM clients WHERE id = NEW.client_id AND tenant_id <> NEW.tenant_id)
         BEGIN
           SELECT RAISE(ABORT, 'client_tenant_mismatch');
         END`,
      ).run();
    }
  });
});

describe("T7.2e PIN gates, cookies and tokens", () => {
  const row = async (id: string) =>
    (await findGallery(
      e,
      id.endsWith("-a") ? T1 : T2,
      id.includes("privada") ? "privada" : "boda",
    ))!;

  it("a session cookie minted on A is rejected on B and accepted on A", async () => {
    const gA = await row(A.privada);
    const set = await updateSession(
      browser("/"),
      gA,
      { unlocked: true },
      e,
      T1,
    );
    const req = browser("/", { headers: { Cookie: cookieHeader([set]) } });
    expect((await readGallerySession(req, gA, e, T1))?.unlocked).toBe(true);
    expect(await readGallerySession(req, gA, e, T2)).toBeNull();
    expect(await openGallery(req, gA, e, T1)).not.toBeNull();
    expect(await openGallery(req, gA, e, T2)).toBeNull();
  });

  it("updating a session on B's host keeps what B's earlier cookie held (unlocked, visitor, viewed)", async () => {
    const gB = await row(B.privada);
    const first = await updateSession(
      browser("/"),
      gB,
      { unlocked: true, visitorId: "v-keep" },
      e,
      T2,
    );
    const req = browser("/", { headers: { Cookie: cookieHeader([first]) } });
    const next = await updateSession(req, gB, { viewed: true }, e, T2);
    const payload = await verifyToken<Record<string, unknown>>(
      next.split(";")[0].split("=")[1],
      e.SESSION_SECRET,
    );
    expect(payload).toMatchObject({
      unlocked: true,
      visitorId: "v-keep",
      viewed: true,
      t: T2,
    });
  });

  it("boundToTenant: a claim must equal the request's tenant; no claim only fits tenant #1; nothing fits a missing tenant", () => {
    expect(boundToTenant(T1, T1)).toBe(true);
    expect(boundToTenant(T2, T2)).toBe(true);
    expect(boundToTenant(T2, T1)).toBe(false);
    expect(boundToTenant(T1, T2)).toBe(false);
    expect(boundToTenant(undefined, T1)).toBe(true);
    expect(boundToTenant(undefined, T2)).toBe(false);
    expect(boundToTenant(null, T1)).toBe(false);
    expect(boundToTenant(7, T1)).toBe(false);
    expect(boundToTenant("", "")).toBe(false);
    expect(boundToTenant(undefined, "")).toBe(false);
  });

  it("the signed payload carries the tenant", async () => {
    const gB = await row(B.privada);
    const set = await updateSession(
      browser("/"),
      gB,
      { unlocked: true },
      e,
      T2,
    );
    const token = set.split(";")[0].split("=")[1];
    const payload = await verifyToken<{ t?: string }>(token, e.SESSION_SECRET);
    expect(payload?.t).toBe(T2);
  });

  it("an open (PIN-less) album row of another tenant is never opened, cookie or not", async () => {
    const solo = (await findGallery(e, T1, "solo-a"))!;
    expect(await openGallery(browser("/"), solo, e, T1)).not.toBeNull();
    expect(await openGallery(browser("/"), solo, e, T2)).toBeNull();
  });

  it("a cookie minted before tenants existed (no tenant in the payload) works for tenant #1 only", async () => {
    const gA = await row(A.privada);
    const legacy = await gallerySessionCookie(
      {
        galleryId: gA.id,
        unlocked: true,
        pf: await pinFingerprint(gA.pinHash, e),
      },
      e,
      { secure: true },
    );
    const req = browser("/", { headers: { Cookie: cookieHeader([legacy]) } });
    expect((await readGallerySession(req, gA, e, T1))?.unlocked).toBe(true);
    expect(await readGallerySession(req, gA, e, T2)).toBeNull();
  });

  it("a cookie that names another tenant is refused even when the gallery matches", async () => {
    const gA = await row(A.privada);
    const forged = await gallerySessionCookie(
      {
        galleryId: gA.id,
        unlocked: true,
        pf: await pinFingerprint(gA.pinHash, e),
        t: T2,
      } as never,
      e,
      { secure: true },
    );
    const req = browser("/", { headers: { Cookie: cookieHeader([forged]) } });
    expect(await readGallerySession(req, gA, e, T1)).toBeNull();
  });

  it("an A cookie relabelled with B's cookie name does not open B's album", async () => {
    const gA = await row(A.privada);
    const gB = await row(B.privada);
    const set = await updateSession(
      browser("/"),
      gA,
      { unlocked: true },
      e,
      T1,
    );
    const token = set.split(";")[0].split("=")[1];
    const name = set.split("=")[0].replace(/a$/, "b");
    const req = browser("/", { headers: { Cookie: `${name}=${token}` } });
    expect(name).toBe(`g_${B.privada.replace(/-/g, "")}`);
    expect(await openGallery(req, gB, e, T2)).toBeNull();
  });

  it("the client PIN cookie is bound to the tenant", async () => {
    const hash = "hash";
    const set = await clientUnlockCookie(
      { id: A.clientVault, pinHash: hash },
      e,
      T1,
      { secure: true },
    );
    const req = browser("/", { headers: { Cookie: cookieHeader([set]) } });
    const client = { id: A.clientVault, pinHash: hash };
    expect(await clientUnlocked(req, client, e, T1)).toBe(true);
    expect(await clientUnlocked(req, client, e, T2)).toBe(false);
    const payload = await verifyToken<{ t?: string }>(
      set.split(";")[0].split("=")[1],
      e.SESSION_SECRET,
    );
    expect(payload?.t).toBe(T1);
  });

  it("a client cookie without a tenant (minted before) works for tenant #1 only", async () => {
    const hash = "hash";
    const token = await signToken(
      {
        k: "client",
        clientId: A.clientVault,
        pf: await pinFingerprint(hash, e),
      },
      e.SESSION_SECRET,
      600,
    );
    const req = browser("/", {
      headers: { Cookie: `c_${A.clientVault.replace(/-/g, "")}=${token}` },
    });
    const client = { id: A.clientVault, pinHash: hash };
    expect(await clientUnlocked(req, client, e, T1)).toBe(true);
    expect(await clientUnlocked(req, client, e, T2)).toBe(false);
  });

  it("the client PIN gate is closed on B with A's unlock, and the step is the client's", async () => {
    const gA = (await findGallery(e, T1, "boveda"))!;
    const gB = (await findGallery(e, T2, "boveda"))!;
    const set = await clientUnlockCookie(
      { id: gA.clientId!, pinHash: gA.clientPinHash! },
      e,
      T1,
      { secure: true },
    );
    const req = browser("/", { headers: { Cookie: cookieHeader([set]) } });
    expect(await clientGateClosed(req, gA, e, T1)).toBe(false);
    expect(await clientGateClosed(req, gA, e, T2)).toBe(true);
    expect((await pinStep(req, gA, e, T2)).step).toBe("client");
    expect(await clientGateClosed(req, gB, e, T2)).toBe(true);
  });

  it("B's client PIN unlocks B only: POST on both hosts", async () => {
    const post = (side: Side, pin: string) =>
      galleryAction(
        {
          request: new Request("https://gallery.381studios.ar/vault/boveda", {
            method: "POST",
            headers: { "CF-Connecting-IP": "203.0.113.70" },
            body: new URLSearchParams({ pin }),
          }),
          context: ctxOf(TENANT_OF[side]),
        } as never,
        { client: "vault", album: "boveda" },
        e,
      ) as Promise<Response & { data: any; init: ResponseInit }>;
    const wrong = await post("b", A.pin);
    expect(wrong.init.status).toBe(400);
    const ok = await post("b", B.pin);
    expect(ok.status).toBe(303);
    const cookie = cookieHeader(cookiesOf(ok));
    expect(cookie).toMatch(/^c_/);
    // With B's unlock, B's album opens and A's stays locked.
    const open = await galleryLoader(
      {
        request: browser("/vault/boveda", { headers: { Cookie: cookie } }),
        context: ctxOf(T2),
      } as never,
      { client: "vault", album: "boveda" },
      e,
    );
    expect((open as unknown as Loaded).data.state).toBe("open");
    const onA = await galleryLoader(
      {
        request: browser("/vault/boveda", { headers: { Cookie: cookie } }),
        context: ctxOf(T1),
      } as never,
      { client: "vault", album: "boveda" },
      e,
    );
    expect((onA as unknown as Loaded).data.state).toBe("locked");
    expect((onA as unknown as Loaded).data.step).toBe("client");
  });

  it("the back-to-client cookie is bound to the tenant", async () => {
    const set = await backCookie(A.clientAcme, 2, e, T1, { secure: true });
    const req = browser("/", { headers: { Cookie: cookieHeader([set]) } });
    expect(await readBackPage(req, A.clientAcme, e, T1)).toBe(2);
    expect(await readBackPage(req, A.clientAcme, e, T2)).toBeNull();
    const payload = await verifyToken<{ t?: string }>(
      set.split(";")[0].split("=")[1],
      e.SESSION_SECRET,
    );
    expect(payload?.t).toBe(T1);
    const legacy = await signToken(
      { k: "back", clientId: A.clientAcme, page: 3 },
      e.SESSION_SECRET,
      600,
    );
    const lreq = browser("/", {
      headers: { Cookie: `b_${A.clientAcme.replace(/-/g, "")}=${legacy}` },
    });
    expect(await readBackPage(lreq, A.clientAcme, e, T1)).toBe(3);
    expect(await readBackPage(lreq, A.clientAcme, e, T2)).toBeNull();
  });

  it("cookies minted on B work on B and not on A (client unlock and back link)", async () => {
    const client = { id: B.clientVault, pinHash: "hash" };
    const unlock = await clientUnlockCookie(client, e, T2, { secure: true });
    const reqU = browser("/", { headers: { Cookie: cookieHeader([unlock]) } });
    expect(await clientUnlocked(reqU, client, e, T2)).toBe(true);
    expect(await clientUnlocked(reqU, client, e, T1)).toBe(false);
    const back = await backCookie(B.clientAcme, 4, e, T2, { secure: true });
    const reqB = browser("/", { headers: { Cookie: cookieHeader([back]) } });
    expect(await readBackPage(reqB, B.clientAcme, e, T2)).toBe(4);
    expect(await readBackPage(reqB, B.clientAcme, e, T1)).toBeNull();
  });

  it("the visitor of another tenant's gallery is not found through B", async () => {
    const gA = (await findGallery(e, T1, "boda"))!;
    const session = {
      galleryId: gA.id,
      unlocked: true,
      visitorId: A.visitor,
      pf: "x",
    };
    expect((await requireVisitor(e, T1, gA, session)).visitor?.id).toBe(
      A.visitor,
    );
    expect((await requireVisitor(e, T2, gA, session)).visitor).toBeNull();
  });
});

describe("T7.2e visitor data: favorites, approvals, visitors, views", () => {
  const call = (
    fn:
      | typeof favAction
      | typeof favLoader
      | typeof approvalAction
      | typeof visitorAction,
    side: Side,
    slug: string,
    path: string,
    method: string,
    body?: unknown,
    cookie?: string,
  ) =>
    fn({
      request: browser(path, {
        method,
        headers: {
          "Content-Type": "application/json",
          ...(cookie ? { Cookie: cookie } : {}),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      params: { slug },
      context: ctxOf(TENANT_OF[side]),
    } as never) as Promise<Response>;

  it("B cannot favorite A's photo through the shared slug; A's rows do not move", async () => {
    const before = await snapshotOf(T1);
    const cookie = await sessionFor(B.boda, B.visitor, T2);
    const r = await call(
      favAction,
      "b",
      "boda",
      "/api/g/boda/favorites",
      "POST",
      { photoId: A.bodaP2, on: true },
      cookie,
    );
    expect(r.status).toBe(404);
    expect(await json(r)).toEqual({ error: "not_found" });
    expect(await snapshotOf(T1)).toBe(before);
    expect(
      (await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM favorites WHERE photo_id = ?1",
      )
        .bind(A.bodaP2)
        .first<{ n: number }>())!.n,
    ).toBe(0);
  });

  it("B's favorite lands in B's rows with B's tenant, and never in A's", async () => {
    const before = await snapshotOf(T1);
    const cookie = await sessionFor(B.boda, B.visitor, T2);
    const r = await call(
      favAction,
      "b",
      "boda",
      "/api/g/boda/favorites",
      "POST",
      { photoId: B.bodaP2, on: true },
      cookie,
    );
    expect(r.status).toBe(200);
    const rows = (
      await env.DB.prepare(
        "SELECT tenant_id, gallery_id, photo_id FROM favorites WHERE photo_id = ?1",
      )
        .bind(B.bodaP2)
        .all()
    ).results;
    expect(rows).toEqual([
      { tenant_id: T2, gallery_id: B.boda, photo_id: B.bodaP2 },
    ]);
    expect(await snapshotOf(T1)).toBe(before);
    // and the read model on both hosts
    expect(
      (
        await json(
          await call(
            favLoader,
            "b",
            "boda",
            "/api/g/boda/favorites",
            "GET",
            undefined,
            cookie,
          ),
        )
      ).favorites,
    ).toEqual([B.bodaP1, B.bodaP2]);
    const cookieA = await sessionFor(A.boda, A.visitor, T1);
    expect(
      (
        await json(
          await call(
            favLoader,
            "a",
            "boda",
            "/api/g/boda/favorites",
            "GET",
            undefined,
            cookieA,
          ),
        )
      ).favorites,
    ).toEqual([A.bodaP1]);
  });

  it("A's session on B's host reads nothing of A (same slug, other visitor)", async () => {
    const cookieA = await sessionFor(A.boda, A.visitor, T1);
    const r = await json(
      await call(
        favLoader,
        "b",
        "boda",
        "/api/g/boda/favorites",
        "GET",
        undefined,
        cookieA,
      ),
    );
    expect(r).toEqual({ visitor: null, favorites: [] });
    // Relabelled with B's cookie name: still nothing (the payload names A's gallery).
    const name = `g_${B.boda.replace(/-/g, "")}`;
    const relabelled = cookieA.replace(/^[^=]+/, name);
    const r2 = await json(
      await call(
        favLoader,
        "b",
        "boda",
        "/api/g/boda/favorites",
        "GET",
        undefined,
        relabelled,
      ),
    );
    expect(r2).toEqual({ visitor: null, favorites: [] });
  });

  it("removing a favorite on B never removes A's", async () => {
    const before = await snapshotOf(T1);
    const cookie = await sessionFor(B.boda, B.visitor, T2);
    const r = await call(
      favAction,
      "b",
      "boda",
      "/api/g/boda/favorites",
      "POST",
      { photoId: A.bodaP1, on: false },
      cookie,
    );
    expect(r.status).toBe(200);
    expect(await snapshotOf(T1)).toBe(before);
  });

  it("anonymous visitors and email visitors are created in the host's tenant", async () => {
    await env.DB.prepare(
      "UPDATE galleries SET require_email = 0 WHERE id IN (?1, ?2)",
    )
      .bind(A.solo, B.solo)
      .run();
    const r = await call(
      favAction,
      "b",
      "solo-b",
      "/api/g/solo-b/favorites",
      "POST",
      { photoId: B.soloP1, on: true },
    );
    expect(r.status).toBe(200);
    const v = await call(
      visitorAction,
      "b",
      "solo-b",
      "/api/g/solo-b/visitor",
      "POST",
      { email: "new@x.test" },
    );
    expect(await json(v)).toEqual({ ok: true });
    const rows = (
      await env.DB.prepare(
        "SELECT tenant_id, gallery_id, email FROM visitors WHERE email NOT LIKE '%@x.test' OR email = 'new@x.test' ORDER BY email",
      ).all()
    ).results as { tenant_id: string; gallery_id: string; email: string }[];
    expect(rows.every((x) => x.tenant_id === T2)).toBe(true);
    expect(rows.map((x) => x.gallery_id)).toEqual([B.solo, B.solo]);
    expect((await snapshotOf(T1)).includes("anon-")).toBe(false);
  });

  it("the favorites query and cap count only the tenant's rows", async () => {
    const rows = await visibleFavoritesQuery(db, T2, A.visitor, A.boda);
    expect(rows).toEqual([]);
    expect(await visibleFavoritesQuery(db, T1, A.visitor, A.boda)).toEqual([
      { id: A.bodaP1 },
    ]);
  });

  it("B cannot approve A's photo version; A's approvals do not move", async () => {
    const before = await snapshotOf(T1);
    const cookie = await sessionFor(B.vers, B.visitorV, T2);
    const r = await call(
      approvalAction,
      "b",
      "versionada",
      "/api/g/versionada/approvals",
      "POST",
      { photoId: A.versP, version: 2, on: true },
      cookie,
    );
    expect(r.status).toBe(404);
    const off = await call(
      approvalAction,
      "b",
      "versionada",
      "/api/g/versionada/approvals",
      "POST",
      { photoId: A.versP, version: 2, on: false },
      cookie,
    );
    expect(off.status).toBe(200);
    expect(await snapshotOf(T1)).toBe(before);
  });

  it("an approval on B is B's row, listed only on B", async () => {
    await env.DB.prepare("DELETE FROM photo_approvals WHERE tenant_id = ?1")
      .bind(T2)
      .run();
    const cookie = await sessionFor(B.vers, B.visitorV, T2);
    const r = await call(
      approvalAction,
      "b",
      "versionada",
      "/api/g/versionada/approvals",
      "POST",
      { photoId: B.versP, version: 2, on: true },
      cookie,
    );
    expect(r.status).toBe(200);
    expect(
      (
        await env.DB.prepare(
          "SELECT tenant_id, gallery_id, photo_id FROM photo_approvals WHERE tenant_id = ?1",
        )
          .bind(T2)
          .all()
      ).results,
    ).toEqual([{ tenant_id: T2, gallery_id: B.vers, photo_id: B.versP }]);
    const list = await json(
      await call(
        favLoader,
        "b",
        "versionada",
        "/api/g/versionada/favorites",
        "GET",
        undefined,
        cookie,
      ),
    );
    expect(list.approvals).toEqual([{ id: B.versP, ver: 2 }]);
  });

  it("the approvals list of another tenant's gallery is empty", async () => {
    const gA = (await findGallery(e, T1, "versionada"))!;
    expect((await approvalsField(e, T1, gA, A.visitorV)).approvals).toEqual([
      { id: A.versP, ver: 2 },
    ]);
    expect((await approvalsField(e, T2, gA, A.visitorV)).approvals).toEqual([]);
  });

  it("view rows carry the host's tenant and never cross", async () => {
    await call(favLoader, "a", "boda", "/x", "GET"); // warm nothing
    await env.DB.prepare("DELETE FROM gallery_views").run();
    for (const side of SIDES) {
      const r = await load(
        side,
        side === "a" ? "/acme/boda" : "/boda",
        "boda",
        side === "a" ? "acme" : undefined,
      );
      expect(statusOf(r)).toBe(200);
    }
    const rows = (
      await env.DB.prepare(
        "SELECT tenant_id, gallery_id FROM gallery_views ORDER BY tenant_id",
      ).all()
    ).results;
    expect(rows).toEqual([
      { tenant_id: T1, gallery_id: A.boda },
      { tenant_id: T2, gallery_id: B.boda },
    ]);
  });

  it("the `viewed` cookie a view sets names the host's tenant and is read back there", async () => {
    const r = await load("b", "/boda", "boda");
    const set = cookiesOf(r).find((c) => c.startsWith("g_"))!;
    const payload = await verifyToken<Record<string, unknown>>(
      set.split(";")[0].split("=")[1],
      e.SESSION_SECRET,
    );
    expect(payload).toMatchObject({ viewed: true, t: T2 });
    const gB = (await findGallery(e, T2, "boda"))!;
    const req = browser("/", { headers: { Cookie: cookieHeader([set]) } });
    expect((await readGallerySession(req, gB, e, T2))?.viewed).toBe(true);
    expect(await readGallerySession(req, gB, e, T1)).toBeNull();
  });

  it("insertViewOnce for another tenant's gallery writes nothing", async () => {
    await env.DB.prepare("DELETE FROM gallery_views").run();
    const row = { galleryId: A.boda, visitorId: null, ipHash: "h" } as never;
    await insertViewOnce(e, T2, row);
    expect(
      (await env.DB.prepare("SELECT COUNT(*) AS n FROM gallery_views").first<{
        n: number;
      }>())!.n,
    ).toBe(0);
    await insertViewOnce(e, T1, row);
    expect(
      (await env.DB.prepare("SELECT tenant_id FROM gallery_views").all())
        .results,
    ).toEqual([{ tenant_id: T1 }]);
  });

  it("a visitor-session view of B is logged with B's tenant", async () => {
    await env.DB.prepare("DELETE FROM gallery_views").run();
    const cookie = await sessionFor(B.boda, B.visitor, T2);
    const r = await galleryLoader(
      {
        request: browser("/boda", { headers: { Cookie: cookie } }),
        context: ctxOf(T2),
      } as never,
      { album: "boda" },
      e,
    );
    expect(statusOf(r as never)).toBe(200);
    expect(
      (
        await env.DB.prepare(
          "SELECT tenant_id, gallery_id, visitor_id FROM gallery_views",
        ).all()
      ).results,
    ).toEqual([{ tenant_id: T2, gallery_id: B.boda, visitor_id: B.visitor }]);
  });
});

describe("T7.2e download gates take the host's tenant (the rest is T7.2f)", () => {
  const post = (path: string, body: unknown) =>
    browser(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  beforeEach(async () => {
    await env.DB.prepare("UPDATE galleries SET require_email = 0").run();
  });

  it("a token request through B's host finds only B's photos, never A's", async () => {
    const asB = await handleDownloadTokens(
      post("/api/g/boda/download-tokens", {
        variant: "web",
        photoIds: [A.bodaP1, B.bodaP1],
      }),
      "boda",
      e,
      T2,
    );
    const out = await json(asB);
    expect(out.missing).toEqual([A.bodaP1]);
    expect(out.tokens.map((t: { photoId: string }) => t.photoId)).toEqual([
      B.bodaP1,
    ]);
    const gone = await handleDownloadTokens(
      post("/api/g/solo-a/download-tokens", {
        variant: "web",
        photoIds: [A.soloP1],
      }),
      "solo-a",
      e,
      T2,
    );
    expect(gone.status).toBe(404);
  });

  it("the anonymous visitor and the bulk row of B's host are B's rows", async () => {
    const r = await handleBulk(
      post("/api/g/boda/bulk", { variant: "web", scope: "all" }),
      "boda",
      e,
      T2,
    );
    expect(r.status).toBe(200);
    expect(
      (
        await env.DB.prepare(
          "SELECT tenant_id, gallery_id FROM downloads",
        ).all()
      ).results,
    ).toEqual([{ tenant_id: T2, gallery_id: B.boda }]);
    expect(
      (
        await env.DB.prepare(
          "SELECT DISTINCT tenant_id FROM visitors WHERE email LIKE 'anon-%'",
        ).all()
      ).results,
    ).toEqual([{ tenant_id: T2 }]);
  });
});

/** Every cookie of this response, as {name, payload}. */
async function sessionCookies(res: unknown) {
  const out: { name: string; payload: Record<string, unknown> | null }[] = [];
  for (const c of cookiesOf(res)) {
    const [name, token] = c.split(";")[0].split("=");
    out.push({
      name,
      payload: await verifyToken<Record<string, unknown>>(
        token,
        e.SESSION_SECRET,
      ),
    });
  }
  return out;
}

describe("T7.2e every cookie B's host mints names tenant B and works on B", () => {
  const req = (
    path: string,
    body: unknown,
    headers: Record<string, string> = {},
  ) =>
    browser(path, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  const openB = async () => {
    await env.DB.prepare("UPDATE galleries SET require_email = 0").run();
  };
  const expectB = async (res: unknown, gallery: string) => {
    const cookies = await sessionCookies(res);
    expect(cookies).toHaveLength(1);
    expect(cookies[0].payload).toMatchObject({ galleryId: gallery, t: T2 });
    // ... and the same request cookie is accepted on B, refused on A.
    const gB = (await db.query.galleries.findFirst({
      where: (g, { eq }) => eq(g.id, gallery),
    }))!;
    const set = cookiesOf(res)[0];
    const r = browser("/", { headers: { Cookie: cookieHeader([set]) } });
    expect(await readGallerySession(r, gB, e, T2)).not.toBeNull();
    expect(await readGallerySession(r, gB, e, T1)).toBeNull();
  };

  it("anonymous favorite, email visitor, anonymous approval, download gate", async () => {
    await openB();
    const fav = await favAction({
      request: req("/api/g/solo-b/favorites", { photoId: B.soloP1, on: true }),
      params: { slug: "solo-b" },
      context: ctxOf(T2),
    } as never);
    await expectB(fav, B.solo);
    const vis = await visitorAction({
      request: req("/api/g/solo-b/visitor", { email: "n@x.test" }),
      params: { slug: "solo-b" },
      context: ctxOf(T2),
    } as never);
    await expectB(vis, B.solo);
    const appr = await approvalAction({
      request: req("/api/g/versionada/approvals", {
        photoId: B.versP,
        version: 2,
        on: true,
      }),
      params: { slug: "versionada" },
      context: ctxOf(T2),
    } as never);
    expect((appr as Response).status).toBe(200);
    await expectB(appr, B.vers);
    const rows = (
      await env.DB.prepare(
        "SELECT tenant_id, gallery_id FROM photo_approvals WHERE visitor_id NOT IN (?1, ?2)",
      )
        .bind(B.visitorV, A.visitorV)
        .all()
    ).results;
    expect(rows).toEqual([{ tenant_id: T2, gallery_id: B.vers }]);
    const dl = await handleDownloadTokens(
      req("/api/g/solo-b/download-tokens", {
        variant: "web",
        photoIds: [B.soloP1],
      }),
      "solo-b",
      e,
      T2,
    );
    expect(dl.status).toBe(200);
    await expectB(dl, B.solo);
  });

  it("a correct PIN on B sets B's cookie, and an unlocked B session is not asked again", async () => {
    const form = (pin: string, headers: Record<string, string> = {}) =>
      new Request("https://gallery.381studios.ar/privada", {
        method: "POST",
        headers: { "CF-Connecting-IP": "203.0.113.80", ...headers },
        body: new URLSearchParams({ pin }),
      });
    const ok = await unlockGallery(form(B.pin), "privada", e, T2);
    expect(ok.status).toBe(303);
    const set = (ok as { setCookie: string }).setCookie;
    const cookie = cookieHeader([set]);
    const again = await unlockGallery(
      form("wrong", { Cookie: cookie }),
      "privada",
      e,
      T2,
    );
    expect(again.status).toBe(303);
    const payload = await verifyToken<Record<string, unknown>>(
      set.split(";")[0].split("=")[1],
      e.SESSION_SECRET,
    );
    expect(payload).toMatchObject({ t: T2, galleryId: B.privada });
  });

  it("client unlock then album PIN on B: the page asks for the album's PIN, and it unlocks", async () => {
    const albumPin = await hashPin("3333");
    await env.DB.prepare("UPDATE galleries SET pin_hash = ?1 WHERE id = ?2")
      .bind(albumPin, B.boveda)
      .run();
    const client = (await env.DB.prepare(
      "SELECT pin_hash FROM clients WHERE id = ?1",
    )
      .bind(B.clientVault)
      .first<{ pin_hash: string }>())!;
    const unlock = await clientUnlockCookie(
      { id: B.clientVault, pinHash: client.pin_hash },
      e,
      T2,
      { secure: true },
    );
    const cookie = cookieHeader([unlock]);
    const page = await galleryLoader(
      {
        request: browser("/vault/boveda", { headers: { Cookie: cookie } }),
        context: ctxOf(T2),
      } as never,
      { client: "vault", album: "boveda" },
      e,
    );
    expect((page as unknown as Loaded).data).toMatchObject({
      state: "locked",
      step: "album",
      clientAccepted: true,
    });
    const post = (pin: string) =>
      galleryAction(
        {
          request: new Request("https://gallery.381studios.ar/vault/boveda", {
            method: "POST",
            headers: { "CF-Connecting-IP": "203.0.113.81", Cookie: cookie },
            body: new URLSearchParams({ pin }),
          }),
          context: ctxOf(T2),
        } as never,
        { client: "vault", album: "boveda" },
        e,
      ) as Promise<Response & { data: any; init: ResponseInit }>;
    expect((await post("0000")).init.status).toBe(400);
    const ok = await post("3333");
    expect(ok.status).toBe(303);
    await expectB(ok, B.boveda);
  });

  it("the back-to-client cookie set on B brings the link back on B", async () => {
    const first = await galleryLoader(
      {
        request: browser("/acme/versionada", {
          headers: { Referer: "https://gallery.381studios.ar/acme?pagina=2" },
        }),
        context: ctxOf(T2),
      } as never,
      { client: "acme", album: "versionada" },
      e,
    );
    const back = cookiesOf(first).find((c) => c.startsWith("b_"))!;
    const payload = await verifyToken<Record<string, unknown>>(
      back.split(";")[0].split("=")[1],
      e.SESSION_SECRET,
    );
    expect(payload).toMatchObject({ t: T2, page: 2 });
    const second = await galleryLoader(
      {
        request: browser("/acme/versionada", {
          headers: { Cookie: cookieHeader([back]) },
        }),
        context: ctxOf(T2),
      } as never,
      { client: "acme", album: "versionada" },
      e,
    );
    expect((second as unknown as Loaded).data.backToClient).toEqual({
      name: "Acme B",
      href: "/acme?pagina=2",
    });
  });
});

describe("T7.2e B's own favorites and approvals work end to end (a leaked tenant would silently do nothing)", () => {
  const call = (
    fn: typeof favAction | typeof approvalAction,
    slug: string,
    body: unknown,
    cookie: string,
  ) =>
    fn({
      request: browser(`/api/g/${slug}/x`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify(body),
      }),
      params: { slug },
      context: ctxOf(T2),
    } as never) as Promise<Response>;
  const favs = async () =>
    (
      await env.DB.prepare(
        "SELECT photo_id FROM favorites WHERE tenant_id = ?1 ORDER BY photo_id",
      )
        .bind(T2)
        .all()
    ).results.map((r) => r.photo_id);

  it("favoriting the same photo twice is fine, and un-favoriting removes B's row", async () => {
    const cookie = await sessionFor(B.boda, B.visitor, T2);
    const set = (on: boolean, photoId = B.bodaP1) =>
      call(favAction, "boda", { photoId, on }, cookie);
    expect((await set(true)).status).toBe(200); // already there (seeded)
    expect(await json(await set(true))).toEqual({ ok: true });
    expect((await set(true, B.bodaP2)).status).toBe(200);
    expect(await favs()).toEqual([B.bodaP1, B.bodaP2]);
    expect((await set(false)).status).toBe(200);
    expect(await favs()).toEqual([B.bodaP2]);
  });

  it("the cap counts B's own favorites", async () => {
    await env.DB.prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?3)
       INSERT INTO photos (id, tenant_id, gallery_id, base_name, drive_highres_id, drive_web_id, width, height)
       SELECT 'bulk-' || i, ?1, ?2, 'bulk' || i, 'HI' || i, 'WEB' || i, 3000, 2000 FROM n`,
    )
      .bind(T2, B.boda, FAVORITES_MAX)
      .run();
    await env.DB.prepare(
      `INSERT INTO favorites (tenant_id, gallery_id, visitor_id, photo_id, list_name)
       SELECT ?1, ?2, ?3, id, 'Favoritos' FROM photos WHERE gallery_id = ?2 AND id LIKE 'bulk-%' LIMIT ?4`,
    )
      .bind(T2, B.boda, B.visitor, FAVORITES_MAX - 1)
      .run();
    const cookie = await sessionFor(B.boda, B.visitor, T2);
    const r = await call(
      favAction,
      "boda",
      { photoId: B.bodaP2, on: true },
      cookie,
    );
    expect(r.status).toBe(409);
    expect(await json(r)).toEqual({ error: "limit" });
  });

  it("approving twice is fine and un-approving removes B's row", async () => {
    const cookie = await sessionFor(B.vers, B.visitorV, T2);
    const body = (on: boolean) => ({ photoId: B.versP, version: 2, on });
    expect(
      (await call(approvalAction, "versionada", body(true), cookie)).status,
    ).toBe(200);
    const rows = async () =>
      (await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM photo_approvals WHERE tenant_id = ?1",
      )
        .bind(T2)
        .first<{ n: number }>())!.n;
    expect(await rows()).toBe(1);
    expect(
      (await call(approvalAction, "versionada", body(false), cookie)).status,
    ).toBe(200);
    expect(await rows()).toBe(0);
  });

  it("B's versioned album opens with its versions and round", async () => {
    const r = await load("b", "/acme/versionada", "versionada", "acme");
    expect(r.data.gallery.approvals).toBe(true);
    expect(r.data.photos[0].ver).toBe(2);
    expect(r.data.photos[0].versions).toHaveLength(2);
  });
});

describe("T7.2e a visitor that already exists on B is found on B", () => {
  const cookieB = () => sessionFor(B.boda, B.visitor, T2);
  const post = (path: string, body: unknown, cookie: string) =>
    browser(path, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify(body),
    });
  const visitors = async () =>
    (await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM visitors WHERE tenant_id = ?1",
    )
      .bind(T2)
      .first<{ n: number }>())!.n;
  beforeEach(async () => {
    await env.DB.prepare("UPDATE galleries SET require_email = 0").run();
  });

  it("the email form updates the session's visitor instead of creating another", async () => {
    const before = await visitors();
    const r = await visitorAction({
      request: post(
        "/api/g/boda/visitor",
        { email: "new@x.test" },
        await cookieB(),
      ),
      params: { slug: "boda" },
      context: ctxOf(T2),
    } as never);
    expect(await json(r as Response)).toEqual({ ok: true });
    expect(await visitors()).toBe(before);
    expect(
      (await env.DB.prepare("SELECT email FROM visitors WHERE id = ?1")
        .bind(B.visitor)
        .first<{ email: string }>())!.email,
    ).toBe("new@x.test");
  });

  it("download tokens and the favorites bulk run belong to that visitor", async () => {
    const before = await visitors();
    const tokens = await handleDownloadTokens(
      post(
        "/api/g/boda/download-tokens",
        { variant: "web", photoIds: [B.bodaP1] },
        await cookieB(),
      ),
      "boda",
      e,
      T2,
    );
    const out = await json(tokens);
    const claims = await verifyToken<{ vid?: string }>(
      out.tokens[0].url.replace("/dl/", ""),
      env.DOWNLOAD_SECRET,
    );
    expect(claims?.vid).toBe(B.visitor);
    const bulk = await handleBulk(
      post(
        "/api/g/boda/bulk",
        { variant: "web", scope: "favorites" },
        await cookieB(),
      ),
      "boda",
      e,
      T2,
    );
    expect((await json(bulk)).photoIds).toEqual([B.bodaP1]);
    expect(await visitors()).toBe(before);
  });
});

describe("T7.2e photo versions", () => {
  it("version rows are read inside the tenant only", async () => {
    expect(
      (await loadGalleryVersions(e, T1, A.vers)).get(A.versP),
    ).toHaveLength(2);
    expect((await loadGalleryVersions(e, T2, A.vers)).size).toBe(0);
    expect((await loadVersionsOf(e, T1, [A.versP])).get(A.versP)).toHaveLength(
      2,
    );
    expect((await loadVersionsOf(e, T2, [A.versP])).size).toBe(0);
    expect((await loadVersionsOf(e, T2, [B.versP, A.versP])).size).toBe(1);
  });

  it("latestOf and servedPhoto of another tenant's photo use no foreign version", async () => {
    const [photo] = (
      await env.DB.prepare(
        "SELECT drive_highres_id AS driveHighresId, drive_web_id AS driveWebId, drive_ig_id AS driveIgId, drive_thumb_id AS driveThumbId, drive_wm_id AS driveWmId, drive_thumb_wm_id AS driveThumbWmId, drive_tiff_id AS driveTiffId, variant_versions AS variantVersions, id FROM photos WHERE id = ?1",
      )
        .bind(A.versP)
        .all()
    ).results as never[];
    const g = { versioning: true, mode: "delivery" };
    const asA = await latestOf(e, T1, g, [photo]);
    const asB = await latestOf(e, T2, g, [photo]);
    expect((asA[0] as { version?: number }).version).toBe(2);
    expect((asB[0] as { version?: number }).version).toBeUndefined();
    const req = new Request("https://x.test/img?ver=2");
    expect(await servedPhoto(req, e, T2, photo, g)).toBeNull();
    expect(await servedPhoto(req, e, T1, photo, g)).not.toBeNull();
  });
});

describe("T7.2e /img and the preview", () => {
  const googleEnv = { ...env, DRIVE_MODE: "google" } as Env;
  const JPEG = new Uint8Array([0xff, 0xd8, 1, 2, 3, 4, 5, 0xff, 0xd9]);
  function spies() {
    const calls: string[] = [];
    const gets: string[] = [];
    const drive = {
      async streamFile(id: string) {
        calls.push(id);
        return new Response(JPEG.slice(), {
          headers: { "Content-Length": String(JPEG.length) },
        });
      },
    } as unknown as DriveClient;
    const CACHE = new Proxy(env.CACHE, {
      get(t, p) {
        const v = (t as never)[p];
        if (p === "get")
          return (k: string) => (
            gets.push(k),
            (v as (k: string) => unknown).call(t, k)
          );
        return typeof v === "function"
          ? (v as (...a: unknown[]) => unknown).bind(t)
          : v;
      },
    });
    return { calls, gets, drive, e: { ...googleEnv, CACHE } as Env };
  }
  const ctx = { waitUntil() {} } as never;
  const serve = (
    s: ReturnType<typeof spies>,
    tenantId: string,
    photoId: string,
    variant = "thumb",
    qs = "",
  ) =>
    serveImage(
      new Request(`https://x.test/img/${photoId}/${variant}${qs}`),
      { photoId, variant },
      s.e,
      ctx,
      { drive: s.drive, tenantId },
    );

  it("a photo id of A on B's host is the uniform 404 with no Drive call and no R2 read", async () => {
    const s = spies();
    await env.CACHE.put(`${A.bodaP1}/thumb`, JPEG);
    const missing = await serve(s, T2, "p-does-not-exist");
    for (const id of [A.bodaP1, A.versP, A.privadaP1, A.bovedaP1]) {
      const r = await serve(s, T2, id);
      expect(r.status).toBe(404);
      expect(await r.text()).toBe("Not found");
      expect(Object.fromEntries(r.headers)).toEqual(
        Object.fromEntries(missing.headers),
      );
    }
    const v = await serve(s, T2, A.versP, "thumb", "?ver=2");
    expect(v.status).toBe(404);
    expect(s.calls).toEqual([]);
    expect(
      s.gets.filter((k) => k.startsWith("p-") && !k.startsWith("p-does")),
    ).toEqual([]);
  });

  it("the same ids on their own host are served from their own Drive files", async () => {
    const s = spies();
    expect((await serve(s, T1, A.bodaP1)).status).toBe(200);
    expect((await serve(s, T2, B.bodaP1)).status).toBe(200);
    expect(s.calls).toEqual([`TH-${A.bodaP1}-v1`, `TH-${B.bodaP1}-v1`]);
    // T7.2g: each Drive miss spent the budget of its own tenant (key `img:<ip>:<gallery>`).
    for (const [t, g] of [
      [T1, A.boda],
      [T2, B.boda],
    ] as const) {
      const r = await env.DB.prepare(
        "SELECT key FROM rate_limits WHERE tenant_id = ?1 AND key LIKE 'img:%'",
      )
        .bind(t)
        .all<{ key: string }>();
      expect(r.results.map((x) => x.key.split(":")[2])).toEqual([g]);
    }
  });

  it("the admin variant and the route loader follow the host too", async () => {
    const s = spies();
    const r = await serveImage(
      new Request(`https://x.test/admin/img/${A.bodaP1}/thumb`),
      { photoId: A.bodaP1, variant: "thumb" },
      s.e,
      ctx,
      { drive: s.drive, tenantId: T2 },
      { admin: true },
    );
    expect(r.status).toBe(404);
    expect(s.calls).toEqual([]);
    const viaRoute = await imgLoader({
      request: browser(`/img/${A.bodaP1}/thumb`),
      params: { photoId: A.bodaP1, variant: "thumb" },
      context: ctxOf(T2),
    } as never);
    expect((viaRoute as Response).status).toBe(404);
  });

  it("the preview is per tenant", async () => {
    const dev = { ...e, DRIVE_MODE: "mock", ALLOW_DEV_ADMIN: "1" } as Env;
    const req = new Request("http://localhost/admin/g/x/preview");
    await expect(previewData(req, dev, A.boda, T2)).rejects.toMatchObject({
      status: 404,
    });
    const own = await previewData(req, dev, B.boda, T2);
    expect(own.gallery.title).toBe("Boda B");
    expect(own.photos.map((p) => p.id)).toEqual([B.bodaP1, B.bodaP2]);
    const asA = await previewData(req, dev, A.boda, T1);
    expect(asA.photos.map((p) => p.id)).toEqual([A.bodaP1, A.bodaP2]);
  });

  it("the manifest of an album of another tenant is the generic one", async () => {
    const m = async (side: Side, slug: string) =>
      (
        await handleManifest(
          browser(`/api/g/${slug}/manifest`),
          slug,
          e,
          TENANT_OF[side],
        )
      ).text();
    expect(await m("b", "solo-a")).toBe(await m("b", "nope"));
    expect(await m("b", "solo-b")).not.toBe(await m("b", "nope"));
    expect(await m("a", "solo-b")).toBe(await m("a", "nope"));
  });
});

describe("T7.2e versioned photos, the home cap and every writer of views and downloads", () => {
  const googleEnv = { ...env, DRIVE_MODE: "google" } as Env;
  const JPEG = new Uint8Array([0xff, 0xd8, 1, 2, 3, 0xff, 0xd9]);
  const drive = (calls: string[]) =>
    ({
      async streamFile(id: string) {
        calls.push(id);
        return new Response(JPEG.slice(), {
          headers: { "Content-Length": String(JPEG.length) },
        });
      },
    }) as unknown as DriveClient;
  const get = (tenantId: string, photoId: string, qs: string, d: DriveClient) =>
    serveImage(
      new Request(`https://x.test/img/${photoId}/thumb${qs}`),
      { photoId, variant: "thumb" },
      googleEnv,
      { waitUntil() {} } as never,
      { drive: d, tenantId },
    );

  it("a versioned photo of B is served on B at the shown version and at ?ver=1, never on A", async () => {
    const calls: string[] = [];
    const d = drive(calls);
    expect((await get(T2, B.versP, "", d)).status).toBe(200);
    expect((await get(T2, B.versP, "?ver=1", d)).status).toBe(200);
    expect(calls).toEqual([`TH-${B.versP}-v2`, `TH-${B.versP}-v1`]);
    expect((await get(T2, B.versP, "?ver=3", d)).status).toBe(404);
    const other: string[] = [];
    expect((await get(T1, B.versP, "", drive(other))).status).toBe(404);
    expect((await get(T1, B.versP, "?ver=1", drive(other))).status).toBe(404);
    expect(other).toEqual([]);
  });

  it("more than HOME_CAP newer albums of A leave B's home complete", async () => {
    const n = HOME_CAP + 5;
    await env.DB.prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?3)
       INSERT INTO galleries (id, tenant_id, drive_folder_id, slug, title, status, show_on_home, event_date)
       SELECT 'g-flood-' || i, ?1, 'folder-flood-' || i, 'flood-' || i, 'Flood ' || i, 'published', 1, '2030-01-01' FROM n`,
    )
      .bind(T1, "", n)
      .run();
    await env.DB.prepare(
      `INSERT INTO photos (id, tenant_id, gallery_id, base_name, drive_highres_id, drive_web_id, width, height)
       SELECT 'p-' || id, tenant_id, id, 'img', 'HI' || id, 'WEB' || id, 3000, 2000 FROM galleries WHERE id LIKE 'g-flood-%'`,
    ).run();
    const a = await loadHome(e, T1);
    expect(a.items).toHaveLength(HOME_CAP);
    const b = await loadHome(e, T2);
    expect(b.items.map((x) => x.slug).sort()).toEqual(
      ["boda", B.soloSlug, "versionada"].sort(),
    );
  });

  it("every writer of gallery_views and downloads names the tenant (no FK ties these tables to a gallery)", () => {
    const files = import.meta.glob("../app/lib/server/**/*.ts", {
      query: "?raw",
      import: "default",
      eager: true,
    }) as Record<string, string>;
    const writers = Object.entries(files)
      .filter(([, src]) =>
        /insert\(schema\.(downloads|galleryViews)\)|INSERT INTO (downloads|gallery_views)/.test(
          src,
        ),
      )
      .map(([f]) => f.replace("../app/lib/server/", ""))
      .sort();
    // A new writer must be added here AND get a test that proves its tenant.
    expect(writers).toEqual([
      "download-serve.ts",
      "downloads.ts",
      "gallery-views.ts",
    ]);
    for (const w of writers) {
      const src = files[`../app/lib/server/${w}`];
      for (const m of src.matchAll(
        /insert\(schema\.(downloads|galleryViews)\)\s*\.values\(\{([\s\S]*?)\}\)/g,
      ))
        expect(m[2], w).toMatch(/\btenantId\b/);
    }
    expect(files["../app/lib/server/gallery-views.ts"]).toMatch(
      /INSERT INTO gallery_views[\s\S]*tenant_id = \$\{param\("tenantId"\)\}/,
    );
  });

  it("a served download logs the host's tenant (mock and Drive paths share logDownload)", async () => {
    const { serveDownload } = await import("../app/lib/server/download-serve");
    const { accessFingerprint } = await import("../app/lib/server/access");
    const token = await signToken(
      {
        t: "dl",
        jti: "j-own-b",
        g: B.boda,
        p: B.bodaP1,
        v: "web",
        vid: B.visitor,
        pf: await accessFingerprint(e, T2, { pinHash: null } as never),
        tn: T2,
      },
      env.DOWNLOAD_SECRET,
      600,
    );
    const res = await serveDownload(
      new Request("https://b.test/dl/x", {
        headers: { "CF-Connecting-IP": "198.51.100.10" },
      }),
      token,
      googleEnv,
      { drive: drive([]), tenantId: T2 },
    );
    expect(res.status).toBe(200);
    expect(
      (
        await env.DB.prepare(
          "SELECT tenant_id FROM downloads WHERE token_id = 'j-own-b'",
        ).all()
      ).results,
    ).toEqual([{ tenant_id: T2 }]);
  });
});

describe("T7.2e nothing public is shared across hosts", () => {
  it("only the legacy-host redirect and the studio logo may say `public`; every page, JSON and image is private or no-store", () => {
    const files = import.meta.glob("../app/**/*.{ts,tsx}", {
      query: "?raw",
      import: "default",
      eager: true,
    }) as Record<string, string>;
    const sharing = Object.entries(files)
      .filter(([, src]) => /["'`]public, /.test(src))
      .map(([f]) => f.replace("../app/", "app/"))
      .sort();
    // The redirect target is the fixed PUBLIC_ORIGIN (no tenant data); the
    // logo URL is per host and its object differs per tenant (T7.2d).
    expect(sharing).toEqual([
      "app/lib/server/legacy-redirect.ts",
      "app/lib/server/logo.ts",
    ]);
    for (const f of [
      "../app/lib/server/gallery-route.ts",
      "../app/lib/server/images.ts",
      "../app/lib/server/http.ts",
      "../app/routes/home.tsx",
    ])
      expect(files[f], f).not.toMatch(/s-maxage|["'`]public/);
  });
});

describe("T7.2e a request without a tenant fails closed", () => {
  const noTenant = () => ctxOf(null);
  const args = (extra: object = {}) =>
    ({
      request: browser("/boda"),
      context: noTenant(),
      params: { slug: "boda", photoId: A.bodaP1, variant: "thumb" },
      ...extra,
    }) as never;

  it("rejects on every public entry point, never answering as tenant #1", async () => {
    await expect(galleryLoader(args(), { album: "boda" }, e)).rejects.toThrow();
    await expect(galleryAction(args(), { album: "boda" }, e)).rejects.toThrow();
    await expect(homeLoader(args())).rejects.toThrow();
    await expect(homeLoader()).rejects.toThrow();
    await expect(favLoader(args())).rejects.toThrow();
    await expect(
      favAction(
        args({ request: browser("/", { method: "POST", body: "{}" }) }),
      ),
    ).rejects.toThrow();
    await expect(
      approvalAction(
        args({ request: browser("/", { method: "POST", body: "{}" }) }),
      ),
    ).rejects.toThrow();
    await expect(
      visitorAction(
        args({ request: browser("/", { method: "POST", body: "{}" }) }),
      ),
    ).rejects.toThrow();
    await expect(imgLoader(args())).rejects.toThrow();
    await expect(manifestLoader(args())).rejects.toThrow();
  });

  it("an empty tenant id is refused by the data layer", async () => {
    await expect(findGallery(e, "", "boda")).rejects.toThrow();
    await expect(loadHome(e, "")).rejects.toThrow();
    await expect(loadGalleryVersions(e, "", A.vers)).rejects.toThrow();
  });
});

describe("T7.2e query cost stays the same for a tenant that is not #1", () => {
  it("the client page makes CLIENT_PAGE_D1_QUERIES queries and binds under the cap", async () => {
    const { meterD1 } = await import("../app/lib/server/d1-meter");
    const { CLIENT_PAGE_D1_QUERIES, D1_MAX_BOUND_PARAMS } =
      await import("../app/lib/server/d1-limits");
    const { capturingBindsEnv } = await import("./support/binds");
    const m = meterD1(env);
    const { e: ce, binds } = capturingBindsEnv(m.env);
    const r = await galleryLoader(
      { request: browser("/acme"), context: ctxOf(T2) } as never,
      { album: "acme" },
      ce,
    );
    expect((r as unknown as Loaded).data.state).toBe("client");
    expect(m.used()).toBe(CLIENT_PAGE_D1_QUERIES);
    for (const b of binds)
      expect(b.length).toBeLessThanOrEqual(D1_MAX_BOUND_PARAMS);
  });
});

void vi;
void cookieShapes;
