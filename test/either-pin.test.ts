import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb, schema } from "../app/db";
import { TENANT_1_ID } from "../app/lib/constants";
import { hashPin } from "../app/lib/server/crypto";
import {
  handleDownloadTokens,
  serveDownload,
} from "../app/lib/server/downloads";
import {
  handleListFavorites,
  handleSetFavorite,
} from "../app/lib/server/favorites";
import { loadGallery, unlockGallery } from "../app/lib/server/gallery";
import { serveImage } from "../app/lib/server/images";
import { en } from "../app/i18n/en";
import { es } from "../app/i18n/es";
import { migrateDb, resetTables } from "./support/d1";

// Either PIN unlocks: the client PIN opens every album of the client (own-PIN
// ones too); an album PIN opens that album only. One gate, one box.
const e = { ...env, DRIVE_MODE: "mock" } as Env;
const db = getDb(env);
const O = "https://s.test";
const CA = "cccccccc-0000-0000-0000-0000000000e1";
const CB = "cccccccc-0000-0000-0000-0000000000e2";
const CLIENT_PIN = "client-pin-1";
const VIP_PIN = "vip-pin-123";
const DUO_PIN = "duo-pin-456";
const IP = "203.0.113.50";
const hashes = { client: "", other: "", vip: "", duo: "" };

beforeAll(async () => {
  await migrateDb();
  hashes.client = await hashPin(CLIENT_PIN);
  hashes.other = await hashPin("beta-pin-999");
  hashes.vip = await hashPin(VIP_PIN);
  hashes.duo = await hashPin(DUO_PIN);
});
beforeEach(() =>
  resetTables(
    "rate_limits",
    "downloads",
    "favorites",
    "visitors",
    "gallery_views",
    "photos",
    "galleries",
    "clients",
  ),
);

async function addClient(id: string, slug: string, pinHash: string | null) {
  await db
    .insert(schema.clients)
    .values({ tenantId: TENANT_1_ID, id, slug, name: slug, pinHash });
}
async function addAlbum(
  slug: string,
  clientId: string | null,
  pinHash: string | null = null,
) {
  await db.insert(schema.galleries).values({
    tenantId: TENANT_1_ID,
    id: `g-${slug}`,
    driveFolderId: `drive-${slug}`,
    slug,
    title: `Title ${slug}`,
    status: "published",
    clientId,
    pinHash,
    requireEmail: false,
  });
  await db.insert(schema.photos).values({
    tenantId: TENANT_1_ID,
    id: `p-${slug}`,
    galleryId: `g-${slug}`,
    baseName: `IMG_${slug}`,
    driveHighresId: "hr",
    driveWebId: "web",
    driveThumbId: "th",
    highresBytes: 1,
    sort: 0,
    width: 3,
    height: 2,
  });
}
/** acme (PIN) with vip and duo (own PINs) and plain; beta (PIN) with other. */
async function seed() {
  await addClient(CA, "acme", hashes.client);
  await addClient(CB, "beta", hashes.other);
  await addAlbum("vip", CA, hashes.vip);
  await addAlbum("duo", CA, hashes.duo);
  await addAlbum("plain", CA);
  await addAlbum("other", CB);
}
const setClientPin = (pinHash: string | null) =>
  db.update(schema.clients).set({ pinHash }).where(eq(schema.clients.id, CA));
const setAlbum = (
  slug: string,
  set: Partial<typeof schema.galleries.$inferInsert>,
) =>
  db.update(schema.galleries).set(set).where(eq(schema.galleries.slug, slug));

const post = (pin: string, ip = IP, cookie = "") =>
  new Request(`${O}/x`, {
    method: "POST",
    headers: {
      ...(cookie ? { Cookie: cookie } : {}),
      "Content-Type": "application/x-www-form-urlencoded",
      "CF-Connecting-IP": ip,
      "Sec-Fetch-Site": "same-origin",
    },
    body: new URLSearchParams({ pin }).toString(),
  });
const get = (cookie = "", path = "/x") =>
  new Request(`${O}${path}`, {
    headers: { ...(cookie ? { Cookie: cookie } : {}), "CF-Connecting-IP": IP },
  });
const json = (path: string, body: unknown, cookie = "") =>
  new Request(`${O}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "CF-Connecting-IP": IP,
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: JSON.stringify(body),
  });
const tryPin = (slug: string, pin: string, ip = IP, cookie = "") =>
  unlockGallery(post(pin, ip, cookie), slug, e, TENANT_1_ID);
async function unlock(slug: string, pin: string) {
  const r = await tryPin(slug, pin);
  expect(r.status).toBe(303);
  return (r as { setCookie: string }).setCookie.split(";")[0];
}
const state = async (slug: string, cookie = "") =>
  (await loadGallery(get(cookie), slug, e, TENANT_1_ID)).data.state;
const states = async (cookie: string) => [
  await state("vip", cookie),
  await state("duo", cookie),
  await state("plain", cookie),
  await state("other", cookie),
];

describe("either PIN unlocks an album", () => {
  it("the client PIN opens every album of the client, own-PIN ones included, never another client's", async () => {
    await seed();
    const c = await unlock("vip", CLIENT_PIN);
    expect(c).toMatch(/^c_/);
    expect(await states(c)).toEqual(["open", "open", "open", "locked"]);
  });

  it("the client PIN typed on a plain album opens the own-PIN ones too", async () => {
    await seed();
    expect(await states(await unlock("plain", CLIENT_PIN))).toEqual([
      "open",
      "open",
      "open",
      "locked",
    ]);
  });

  it("an album PIN opens that album only, with no client PIN asked", async () => {
    await seed();
    const c = await unlock("vip", VIP_PIN);
    expect(c).toMatch(/^g_/);
    expect(await states(c)).toEqual(["open", "locked", "locked", "locked"]);
  });

  it("an album PIN is worthless on any other album", async () => {
    await seed();
    for (const slug of ["duo", "plain", "other"]) {
      const r = await tryPin(slug, VIP_PIN);
      expect(r.status).toBe(400);
      expect(r).not.toHaveProperty("setCookie");
    }
  });

  it("under a client without PIN only the album PIN opens it; no PIN anywhere is open", async () => {
    await addClient(CA, "acme", null);
    await addAlbum("vip", CA, hashes.vip);
    await addAlbum("plain", CA);
    expect((await tryPin("vip", CLIENT_PIN)).status).toBe(400);
    expect(await state("vip")).toBe("locked");
    expect(await state("plain")).toBe("open");
    expect(await state("vip", await unlock("vip", VIP_PIN))).toBe("open");
  });

  it("the gate and a refusal say nothing about which PIN there is", async () => {
    await seed();
    for (const slug of ["vip", "plain"]) {
      const locked = await loadGallery(get(), slug, e, TENANT_1_ID);
      expect(Object.keys(locked.data).sort()).toEqual([
        "palette",
        "slug",
        "state",
        "title",
      ]);
      expect(await tryPin(slug, "wrong-pin")).toEqual({
        status: 400,
        attempt: 0,
      });
    }
  });
});

describe("a session dies with the PIN that opened it, and only with it", () => {
  it("album PIN changed: the album session dies, the client session does not", async () => {
    await seed();
    const own = await unlock("vip", VIP_PIN);
    const client = await unlock("vip", CLIENT_PIN);
    await setAlbum("vip", { pinHash: await hashPin(VIP_PIN) });
    expect(await state("vip", own)).toBe("locked");
    expect(await state("vip", client)).toBe("open");
  });

  it("client PIN changed or removed: the client session dies, the album session does not", async () => {
    await seed();
    const own = await unlock("vip", VIP_PIN);
    const client = await unlock("vip", CLIENT_PIN);
    await setClientPin(await hashPin(CLIENT_PIN));
    expect(await state("vip", client)).toBe("locked");
    expect(await state("vip", own)).toBe("open");
    await setClientPin(null);
    expect(await state("vip", client)).toBe("locked");
    expect(await state("vip", own)).toBe("open");
    expect(await state("plain")).toBe("open");
  });

  it("an album that loses its own PIN falls back to the client PIN", async () => {
    await seed();
    const own = await unlock("vip", VIP_PIN);
    const client = await unlock("vip", CLIENT_PIN);
    await setAlbum("vip", { pinHash: null });
    expect(await state("vip", own)).toBe("locked");
    expect(await state("vip", client)).toBe("open");
    expect((await tryPin("vip", VIP_PIN)).status).toBe(400);
  });

  it("an album moved to another client: the old client PIN is dead, the album PIN still works", async () => {
    await seed();
    const own = await unlock("vip", VIP_PIN);
    const client = await unlock("vip", CLIENT_PIN);
    await setAlbum("vip", { clientId: CB });
    expect(await state("vip", client)).toBe("locked");
    expect((await tryPin("vip", CLIENT_PIN)).status).toBe(400);
    expect(await state("vip", own)).toBe("open");
  });

  it("a session of an open album never passes a client PIN set later", async () => {
    await addClient(CA, "acme", null);
    await addAlbum("plain", CA);
    const r = await handleSetFavorite(
      json("/api", { photoId: "p-plain", on: true }),
      "plain",
      e,
      TENANT_1_ID,
    );
    const c = r.headers.get("Set-Cookie")!.split(";")[0];
    expect(c).toMatch(/^g_/);
    await setClientPin(hashes.client);
    expect(await state("plain", c)).toBe("locked");
  });

  it("a client-PIN visitor keeps their favorites when the album PIN changes", async () => {
    await seed();
    const client = await unlock("vip", CLIENT_PIN);
    const fav = await handleSetFavorite(
      json("/api", { photoId: "p-vip", on: true }, client),
      "vip",
      e,
      TENANT_1_ID,
    );
    const session = fav.headers.get("Set-Cookie")!.split(";")[0];
    const both = `${client}; ${session}`;
    const list = async () =>
      (
        (await (
          await handleListFavorites(get(both), "vip", e, TENANT_1_ID)
        ).json()) as { favorites: string[] }
      ).favorites;
    expect(await list()).toEqual(["p-vip"]);
    await setAlbum("vip", { pinHash: await hashPin("new-vip-pin") });
    expect(await list()).toEqual(["p-vip"]);
    // ...but that cookie alone grants nothing
    expect(await state("vip", session)).toBe("locked");
  });
});

describe("images and download links follow the same rule", () => {
  const img = async (slug: string, cookie: string) =>
    (
      await serveImage(
        get(cookie, `/img/p-${slug}/thumb`),
        { photoId: `p-${slug}`, variant: "thumb" },
        e,
        { waitUntil() {} },
        { tenantId: TENANT_1_ID } as never,
      )
    ).status;
  const link = async (cookie: string) => {
    const res = await handleDownloadTokens(
      json("/api", { photoIds: ["p-vip"], variant: "highres" }, cookie),
      "vip",
      e,
      TENANT_1_ID,
    );
    expect(res.status).toBe(200);
    return ((await res.json()) as { tokens: { url: string }[] }).tokens[0]!.url;
  };
  const dl = async (url: string) =>
    (
      await serveDownload(get("", url), url.replace("/dl/", ""), e, {
        tenantId: TENANT_1_ID,
      } as never)
    ).status;

  it("images are served with either PIN, and only for the album it opens", async () => {
    await seed();
    const own = await unlock("vip", VIP_PIN);
    const client = await unlock("vip", CLIENT_PIN);
    expect(await img("vip", own)).toBe(302);
    expect(await img("vip", client)).toBe(302);
    expect(await img("plain", client)).toBe(302);
    expect(await img("plain", own)).toBe(404);
    expect(await img("vip", "")).toBe(404);
  });

  it("an album-PIN link survives the client PIN changing and going, not the album PIN changing", async () => {
    await seed();
    const url = await link(await unlock("vip", VIP_PIN));
    expect(await dl(url)).toBe(302);
    await setClientPin(await hashPin("changed-client"));
    expect(await dl(url)).toBe(302);
    await setClientPin(null);
    expect(await dl(url)).toBe(302);
    await setAlbum("vip", { pinHash: await hashPin(VIP_PIN) });
    expect(await dl(url)).toBe(410);
  });

  it("a client-PIN link survives the album PIN changing and going, not the client PIN changing", async () => {
    await seed();
    const url = await link(await unlock("vip", CLIENT_PIN));
    await setAlbum("vip", { pinHash: await hashPin("new-vip-pin") });
    expect(await dl(url)).toBe(302);
    await setAlbum("vip", { pinHash: null });
    expect(await dl(url)).toBe(302);
    await setClientPin(await hashPin(CLIENT_PIN));
    expect(await dl(url)).toBe(410);
  });

  it("removing the client PIN, or moving the album, kills client-PIN links", async () => {
    await seed();
    const url = await link(await unlock("vip", CLIENT_PIN));
    await setAlbum("vip", { clientId: CB });
    expect(await dl(url)).toBe(410);
    await setAlbum("vip", { clientId: CA });
    expect(await dl(url)).toBe(302);
    await setClientPin(null);
    expect(await dl(url)).toBe(410);
  });

  it("removing the album PIN kills album-PIN links", async () => {
    await seed();
    const url = await link(await unlock("vip", VIP_PIN));
    await setAlbum("vip", { pinHash: null });
    expect(await dl(url)).toBe(410);
  });
});

describe("guess budgets and cost", () => {
  const counts = async () =>
    (
      await env.DB.prepare(
        "SELECT key, count FROM rate_limits ORDER BY key",
      ).all<{ key: string; count: number }>()
    ).results;
  const by = async (scope: string, id: string) =>
    (await counts()).find(
      (r) => r.key.startsWith(`${scope}:`) && r.key.endsWith(id),
    )?.count ?? 0;

  it("one wrong entry counts against both the client and the album", async () => {
    await seed();
    await tryPin("vip", "wrong-pin");
    for (const id of [CA, "g-vip"]) {
      expect(await by("pin", id)).toBe(1);
      expect(await by("pinG", id)).toBe(1);
    }
  });

  it("rotating across own-PIN albums never enlarges the client PIN budget", async () => {
    await seed();
    for (const slug of ["vip", "duo", "plain", "vip", "duo"])
      expect((await tryPin(slug, "wrong-pin")).status).toBe(400);
    for (const slug of ["vip", "duo", "plain"])
      expect((await tryPin(slug, CLIENT_PIN)).status).toBe(429);
  });

  it("knowing an album PIN does not refill the client PIN budget", async () => {
    await seed();
    for (let i = 0; i < 4; i++) await tryPin("duo", "wrong-" + i);
    expect((await tryPin("vip", VIP_PIN)).status).toBe(303);
    expect(await by("pin", CA)).toBe(4);
    expect(await by("pinG", CA)).toBe(4);
    expect((await tryPin("plain", "wrong-4")).status).toBe(400);
    expect((await tryPin("plain", CLIENT_PIN)).status).toBe(429);
  });

  it("a correct PIN consumes no gallery-wide budget", async () => {
    await seed();
    await unlock("vip", CLIENT_PIN);
    await unlock("duo", DUO_PIN);
    for (const id of [CA, "g-vip", "g-duo"])
      expect(await by("pinG", id)).toBe(0);
  });

  it("album-PIN guesses are budgeted per album", async () => {
    await addAlbum("vip", null, hashes.vip);
    await addAlbum("duo", null, hashes.duo);
    for (let i = 0; i < 5; i++) await tryPin("vip", "wrong-" + i);
    expect((await tryPin("vip", VIP_PIN)).status).toBe(429);
    expect((await tryPin("duo", DUO_PIN)).status).toBe(303);
  });

  it("the client-wide cap holds across IPs and albums", async () => {
    await seed();
    await env.DB.prepare(
      "INSERT INTO rate_limits (tenant_id, key, count, window_start) VALUES (?1, ?2, 100, ?3)",
    )
      .bind(TENANT_1_ID, `pinG:${CA}`, new Date().toISOString())
      .run();
    expect((await tryPin("vip", CLIENT_PIN, "198.51.100.1")).status).toBe(429);
    expect((await tryPin("duo", DUO_PIN, "198.51.100.2")).status).toBe(429);
  });

  // Workers Free has 10 ms of CPU: one PBKDF2 per PIN that EXISTS, no more.
  it.each([
    ["both PINs", true, true, 2],
    ["client PIN only", true, false, 1],
    ["album PIN only, client without PIN", false, true, 1],
    ["album PIN only, no client", undefined, true, 1],
  ] as const)(
    "a refused entry derives only what exists: %s",
    async (_name, clientPin, ownPin, derivations) => {
      const clientId = clientPin === undefined ? null : CA;
      if (clientId)
        await addClient(CA, "acme", clientPin ? hashes.client : null);
      await addAlbum("vip", clientId, ownPin ? hashes.vip : null);
      const derive = vi.spyOn(crypto.subtle, "deriveBits");
      expect((await tryPin("vip", "wrong-pin")).status).toBe(400);
      expect(derive).toHaveBeenCalledTimes(derivations);
      derive.mockRestore();
      expect((await counts()).length).toBe(4);
    },
  );

  it("an unknown album still pays for exactly one (dummy) derivation", async () => {
    const derive = vi.spyOn(crypto.subtle, "deriveBits");
    expect((await tryPin("nothing", "wrong-pin")).status).toBe(404);
    expect(derive).toHaveBeenCalledTimes(1);
    derive.mockRestore();
  });

  it("an album-PIN visitor who also holds the client PIN keeps album-bound links", async () => {
    await seed();
    const own = await unlock("vip", VIP_PIN);
    const client = await unlock("plain", CLIENT_PIN);
    const res = await handleDownloadTokens(
      json(
        "/api",
        { photoIds: ["p-vip"], variant: "highres" },
        `${own}; ${client}`,
      ),
      "vip",
      e,
      TENANT_1_ID,
    );
    const { url } = ((await res.json()) as { tokens: { url: string }[] })
      .tokens[0]!;
    await setClientPin(await hashPin("changed-client"));
    const dl = await serveDownload(get("", url), url.replace("/dl/", ""), e, {
      tenantId: TENANT_1_ID,
    } as never);
    expect(dl.status).toBe(302);
  });
});

describe("admin texts no longer say two PINs are asked", () => {
  it.each([
    "admin.clients.pin.note",
    "admin.edit.pin.fromClient",
    "admin.help.access-pin-client.a",
    "admin.help.trouble-pin.a",
    "admin.wizard.share.clientPin",
  ] as const)("%s", (k) => {
    expect(es[k]).not.toMatch(/uno después del otro|después del PIN|lo pide/i);
    expect(en[k]).not.toMatch(
      /after the client|one after the other|still ask/i,
    );
    expect(es[k]).toMatch(/abre|abrir|cualquiera/i);
    expect(en[k]).toMatch(/open|either/i);
  });
});
