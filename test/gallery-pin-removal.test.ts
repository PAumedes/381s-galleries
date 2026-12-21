import { TENANT_1_ID } from "../app/lib/constants";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getDb, schema } from "../app/db";
import {
  galleryAction,
  loadGalleryEdit,
} from "../app/lib/server/admin-galleries";
import { hashPin } from "../app/lib/server/crypto";
import { loadGallery, unlockGallery } from "../app/lib/server/gallery";
import { migrateDb, resetTables } from "./support/d1";

// Owner report: "I removed a pin from an album and the album still asks for it".
const e = { ...env, DRIVE_MODE: "mock", ALLOW_DEV_ADMIN: "1" } as Env;
const db = getDb(env);
const ORIGIN = "https://gallery.381studios.ar";
const IP = "203.0.113.9";
const CA = "cccccccc-0000-0000-0000-00000000000a";

beforeAll(migrateDb);
beforeEach(() =>
  resetTables("rate_limits", "gallery_views", "photos", "galleries", "clients"),
);

async function addAlbum(slug: string, clientId: string | null = null) {
  await db.insert(schema.galleries).values({
    tenantId: TENANT_1_ID,
    id: `g-${slug}`,
    driveFolderId: `drive-${slug}`,
    slug,
    title: slug,
    status: "published",
    clientId,
  });
}
const adminPost = (id: string, fields: Record<string, string>, lang = "es") =>
  galleryAction(
    new Request(`http://localhost/admin/g/${id}`, {
      method: "POST",
      headers: { Cookie: `admin_lang=${lang}` },
      body: new URLSearchParams(fields),
    }),
    e,
    TENANT_1_ID,
    id,
  );
const visit = (slug: string, cookie = "") =>
  loadGallery(
    new Request(`${ORIGIN}/x`, {
      headers: {
        ...(cookie ? { Cookie: cookie } : {}),
        "CF-Connecting-IP": IP,
      },
    }),
    slug,
    e,
    TENANT_1_ID,
  ).then((r) => r.data.state);
async function unlockCookie(slug: string, pin: string) {
  const r = await unlockGallery(
    new Request(`${ORIGIN}/x`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "CF-Connecting-IP": IP,
        "Sec-Fetch-Site": "same-origin",
      },
      body: new URLSearchParams({ pin }).toString(),
    }),
    slug,
    e,
    TENANT_1_ID,
  );
  if (r.status !== 303 || !r.setCookie) throw new Error("not unlocked");
  return r.setCookie.split(";")[0]!;
}

describe("album PIN removal end to end", () => {
  it("set, visit asks, remove, new visitor and stale cookie are not asked", async () => {
    await addAlbum("boda");
    expect(
      (
        await adminPost("g-boda", {
          intent: "pin",
          mode: "set",
          pin: "secret-123",
        })
      ).ok,
    ).toBe(true);
    expect(await visit("boda")).toBe("locked");
    const cookie = await unlockCookie("boda", "secret-123");
    expect(await visit("boda", cookie)).toBe("open");
    expect(
      (await adminPost("g-boda", { intent: "pin", mode: "remove" })).ok,
    ).toBe(true);
    expect(await visit("boda")).toBe("open");
    expect(await visit("boda", cookie)).toBe("open");
  });

  it("removing one album's PIN leaves other albums' PINs and cookies alone", async () => {
    await addAlbum("a");
    await addAlbum("b");
    await adminPost("g-a", { intent: "pin", mode: "set", pin: "secret-aaa" });
    await adminPost("g-b", { intent: "pin", mode: "set", pin: "secret-bbb" });
    const cb = await unlockCookie("b", "secret-bbb");
    await adminPost("g-a", { intent: "pin", mode: "remove" });
    expect(await visit("a")).toBe("open");
    expect(await visit("b")).toBe("locked");
    expect(await visit("b", cb)).toBe("open");
  });
});

describe("album under a client with a PIN", () => {
  it("the album editor tells the owner the PIN comes from the client", async () => {
    await db.insert(schema.clients).values({
      tenantId: TENANT_1_ID,
      id: CA,
      slug: "acme",
      name: "Acme",
      pinHash: await hashPin("client-pin-1"),
    });
    await addAlbum("boda", CA);
    expect(await visit("boda")).toBe("locked");
    const r = await adminPost("g-boda", { intent: "pin", mode: "remove" });
    expect(r.ok).toBe(true);
    // Removing the album's own PIN cannot open it: the client still asks.
    expect(await visit("boda")).toBe("locked");
    const data = await loadGalleryEdit(e, TENANT_1_ID, "g-boda");
    expect(data!.gallery.hasPin).toBe(false);
    expect(data!.gallery.clientPinned).toBe(true);
  });
});

describe("removal feedback", () => {
  it("says the client PIN still applies when it does, and 'open' only when it is", async () => {
    await db.insert(schema.clients).values({
      tenantId: TENANT_1_ID,
      id: CA,
      slug: "acme",
      name: "Acme",
      pinHash: await hashPin("client-pin-1"),
    });
    await addAlbum("boda", CA);
    await addAlbum("solo");
    const viaClient = await adminPost("g-boda", {
      intent: "pin",
      mode: "remove",
    });
    expect(viaClient.message).toMatch(/PIN de su cliente sigue vigente/);
    const open = await adminPost("g-solo", { intent: "pin", mode: "remove" });
    expect(open.message).toMatch(/abierta para quien tenga el enlace/);
  });
});

describe("removal feedback by what still gates the album (English)", () => {
  async function clientAlbum(
    over: Partial<typeof schema.galleries.$inferInsert>,
  ) {
    await db.insert(schema.clients).values({
      tenantId: TENANT_1_ID,
      id: CA,
      slug: "acme",
      name: "Acme",
      pinHash: await hashPin("client-pin-1"),
    });
    await db.insert(schema.galleries).values({
      tenantId: TENANT_1_ID,
      id: "g-x",
      driveFolderId: "drive-x",
      slug: "x",
      title: "x",
      clientId: CA,
      ...over,
    });
    return (await adminPost("g-x", { intent: "pin", mode: "remove" }, "en"))
      .message;
  }
  it("published: the client PIN still applies", async () => {
    expect(await clientAlbum({ status: "published" })).toMatch(
      /client's PIN still applies/,
    );
  });
  it("draft: plain removal message, no promise of a prompt", async () => {
    expect(await clientAlbum({ status: "draft" })).toBe(
      "PIN removed. Download links sent earlier stop working.",
    );
  });
  it("archived and expired: plain removal message", async () => {
    expect(await clientAlbum({ status: "archived" })).toMatch(
      /^PIN removed\. Download/,
    );
  });
  it("expired: plain removal message", async () => {
    expect(
      await clientAlbum({
        status: "published",
        expiresAt: "2000-01-01T00:00:00.000Z",
      }),
    ).toMatch(/^PIN removed\. Download/);
  });
  it("published without client: open to anyone", async () => {
    await db.insert(schema.galleries).values({
      tenantId: TENANT_1_ID,
      id: "g-y",
      driveFolderId: "d-y",
      slug: "y",
      title: "y",
      status: "published",
    });
    expect(
      (await adminPost("g-y", { intent: "pin", mode: "remove" }, "en")).message,
    ).toMatch(/open to anyone with the link/);
  });
});
