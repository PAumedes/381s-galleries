import { env } from "cloudflare:workers";
import { RouterContextProvider } from "react-router";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getDb, schema } from "../app/db";
import { clientLogoPath } from "../app/lib/client-logo-url";
import { TENANT_1_ID } from "../app/lib/constants";
import { gallerySessionCookie, pinFingerprint } from "../app/lib/server/auth";
import { saveClientLogo, serveClientLogo } from "../app/lib/server/client-logo";
import { clientUnlockCookie } from "../app/lib/server/client-unlock";
import { executionContext, tenantContext } from "../app/lib/server/context";
import { hashPin } from "../app/lib/server/crypto";
import { unlockGallery } from "../app/lib/server/gallery";
import { galleryLoader } from "../app/lib/server/gallery-route";
import { clearCache } from "./support/cache";
import { migrateDb, resetTables } from "./support/d1";
import { countingEnv } from "./support/warm";
import { PNG } from "./logo-fixtures";

// The logo of a client WITH a PIN: served to a visitor who has unlocked (the
// client PIN, or the own PIN of one of its albums), never to anyone else.
const e = { ...env, DRIVE_MODE: "mock" } as Env;
const db = getDb(env);
const ORIGIN = "https://gallery.381studios.ar";
const OTHER_TENANT = "bbbbbbbb-0000-4000-8000-000000000002";
const CA = "cccccccc-0000-0000-0000-00000000000a";
const CB = "cccccccc-0000-0000-0000-00000000000b";
const CLIENT_PIN = "client-pin-1";
const OWN_PIN = "own-album-pin";

let clientHash = "";
let ownHash = "";
let v = "";

beforeAll(async () => {
  await migrateDb();
  clientHash = await hashPin(CLIENT_PIN);
  ownHash = await hashPin(OWN_PIN);
});
beforeEach(async () => {
  await resetTables(
    "rate_limits",
    "gallery_views",
    "photos",
    "galleries",
    "clients",
  );
  await clearCache();
  await db.insert(schema.clients).values([
    {
      tenantId: TENANT_1_ID,
      id: CA,
      slug: "acme",
      name: "ACME",
      pinHash: clientHash,
    },
    {
      tenantId: TENANT_1_ID,
      id: CB,
      slug: "beta",
      name: "Beta",
      pinHash: clientHash,
    },
  ]);
  await saveClientLogo(e, TENANT_1_ID, CA, PNG);
  v = (await env.DB.prepare("SELECT logo_v FROM clients WHERE id = ?1")
    .bind(CA)
    .first<{ logo_v: string }>())!.logo_v;
});

async function album(
  slug: string,
  clientId: string | null,
  over: Partial<typeof schema.galleries.$inferInsert> = {},
) {
  await db.insert(schema.galleries).values({
    tenantId: TENANT_1_ID,
    id: `g-${slug}`,
    driveFolderId: `drive-${slug}`,
    slug,
    title: `Title ${slug}`,
    status: "published",
    clientId,
    ...over,
  });
}

const pair = (setCookie: string) => setCookie.split(";")[0];
const clientCookie = async (id = CA, hash = clientHash, tenant = TENANT_1_ID) =>
  pair(
    await clientUnlockCookie({ id, pinHash: hash }, e, tenant, {
      secure: true,
    }),
  );
const albumCookie = async (
  slug: string,
  {
    hash = ownHash as string | null,
    unlocked = true,
    tenant = TENANT_1_ID as string,
  } = {},
) =>
  pair(
    await gallerySessionCookie(
      {
        galleryId: `g-${slug}`,
        unlocked,
        pf: await pinFingerprint(hash, e),
        t: tenant,
      },
      e,
      { secure: true },
    ),
  );

const logo = (cookie = "", base: Env = e, version = v) =>
  serveClientLogo(
    new Request(ORIGIN + clientLogoPath("acme", version), {
      headers: cookie ? { Cookie: cookie } : {},
    }),
    base,
    TENANT_1_ID,
    "acme",
  );

async function expectServed(res: Response) {
  expect(res.status).toBe(200);
  // Gated: nothing may keep it, so a changed PIN applies at once.
  expect(res.headers.get("Cache-Control")).toBe("private, no-store");
  expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
  expect(new Uint8Array(await res.arrayBuffer())).toEqual(PNG);
}
async function expectRefused(res: Response) {
  expect(res.status).toBe(404);
  expect(res.headers.get("Cache-Control")).toBe("no-store");
  expect(await res.text()).toBe("Not found");
}

describe("client logo of a PIN client: who gets it", () => {
  it("is served to a visitor who entered the client PIN", async () => {
    await album("boda", CA);
    await expectServed(await logo(await clientCookie()));
  });

  it("is served to a visitor who entered the own PIN of one of the client's albums", async () => {
    await album("boda", CA, { pinHash: ownHash });
    await album("fiesta", CA, { pinHash: await hashPin("another-pin") });
    await expectServed(await logo(await albumCookie("boda")));
  });

  it("is served when a stale cookie sits beside the valid one", async () => {
    await album("boda", CA, { pinHash: ownHash });
    const stale = await albumCookie("boda", { hash: "old" });
    await expectServed(await logo(`${stale}; ${await albumCookie("boda")}`));
  });

  it("is refused to a locked visitor: no cookie, garbage, or a tampered one", async () => {
    await album("boda", CA, { pinHash: ownHash });
    await expectRefused(await logo());
    await expectRefused(
      await logo(`c_${CA.replaceAll("-", "")}=x.y; g_gboda=z`),
    );
    await expectRefused(await logo(`${await clientCookie()}x`));
  });

  it("is refused to a session that never unlocked, or under an old album PIN", async () => {
    await album("boda", CA, { pinHash: ownHash });
    await expectRefused(
      await logo(await albumCookie("boda", { unlocked: false })),
    );
    await expectRefused(await logo(await albumCookie("boda", { hash: "old" })));
  });

  it("an 'unlocked' session of an album without its own PIN proves nothing", async () => {
    await album("open", CA);
    await expectRefused(await logo(await albumCookie("open", { hash: null })));
  });

  it("is refused after the client PIN changes", async () => {
    await album("boda", CA);
    const cookie = await clientCookie();
    await env.DB.prepare("UPDATE clients SET pin_hash = ?1 WHERE id = ?2")
      .bind(await hashPin("new-client-pin"), CA)
      .run();
    await expectRefused(await logo(cookie));
  });

  it("another client's PIN cookie or album does not open it", async () => {
    await album("bb", CB, { pinHash: ownHash });
    await expectRefused(await logo(await clientCookie(CB)));
    await expectRefused(await logo(await albumCookie("bb")));
  });

  it("an album that is unassigned, draft or expired does not open it", async () => {
    await album("solo", null, { pinHash: ownHash });
    await album("dra", CA, { pinHash: ownHash, status: "draft" });
    await album("old", CA, {
      pinHash: ownHash,
      expiresAt: "2020-01-01T00:00:00.000Z",
    });
    for (const slug of ["solo", "dra", "old"])
      await expectRefused(await logo(await albumCookie(slug)));
  });

  it("cookies minted for another tenant do not open it", async () => {
    await album("boda", CA, { pinHash: ownHash });
    await expectRefused(
      await logo(await clientCookie(CA, clientHash, OTHER_TENANT)),
    );
    await expectRefused(
      await logo(await albumCookie("boda", { tenant: OTHER_TENANT })),
    );
  });

  it("still needs the exact current version", async () => {
    await expectRefused(
      await logo(await clientCookie(), e, "0000000000000000"),
    );
  });

  it("a locked request costs one query; an album cookie costs one more", async () => {
    await album("boda", CA, { pinHash: ownHash });
    const locked = countingEnv(e);
    await logo("", locked.e);
    expect(locked.count()).toBe(1);
    const byClient = countingEnv(e);
    await logo(await clientCookie(), byClient.e);
    expect(byClient.count()).toBe(1);
    const byAlbum = countingEnv(e);
    await expectServed(await logo(await albumCookie("boda"), byAlbum.e));
    expect(byAlbum.count()).toBe(2);
  });
});

describe("client logo of a PIN client: what the open album references loads", () => {
  async function openPage(slug: string, cookie: string) {
    const ctx = new RouterContextProvider();
    ctx.set(tenantContext, { id: TENANT_1_ID } as never);
    ctx.set(executionContext, {
      waitUntil() {},
      passThroughException() {},
    } as never);
    const r = (await galleryLoader(
      {
        request: new Request(`${ORIGIN}/acme/${slug}`, {
          headers: { Cookie: cookie },
        }),
        context: ctx,
      } as never,
      { client: "acme", album: slug },
      e,
    )) as unknown as {
      data: { state: string; clientLogo?: { v: string } };
    };
    return r.data;
  }

  it.each([
    ["the client PIN", CLIENT_PIN],
    ["the album's own PIN", OWN_PIN],
  ])("after unlocking with %s", async (_n, pin) => {
    await album("boda", CA, { pinHash: ownHash });
    const unlocked = await unlockGallery(
      new Request(`${ORIGIN}/acme/boda`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "CF-Connecting-IP": "203.0.113.7",
          "Sec-Fetch-Site": "same-origin",
        },
        body: new URLSearchParams({ pin }).toString(),
      }),
      "boda",
      e,
      TENANT_1_ID,
      "acme",
    );
    expect(unlocked.status).toBe(303);
    const cookie = pair((unlocked as { setCookie: string }).setCookie);
    const page = await openPage("boda", cookie);
    expect(page.state).toBe("open");
    expect(page.clientLogo?.v).toBe(v);
    await expectServed(await logo(cookie, e, page.clientLogo!.v));
  });
});
