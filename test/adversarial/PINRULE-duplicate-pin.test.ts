import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getDb, schema } from "../../app/db";
import { TENANT_1_ID } from "../../app/lib/constants";
import { hashPin } from "../../app/lib/server/crypto";
import { loadGallery, unlockGallery } from "../../app/lib/server/gallery";
import { galleryAction } from "../../app/lib/server/admin-galleries";
import { migrateDb, resetTables } from "../support/d1";

const e = { ...env, DRIVE_MODE: "mock" } as Env;
const db = getDb(env);
const O = "https://s.test";
const CA = "cccccccc-0000-0000-0000-0000000000e1";
const CLIENT_PIN = "client-pin-1";
const VIP_PIN = "vip-pin-123";
const headers = { "CF-Connecting-IP": "203.0.113.50" };

beforeAll(migrateDb);
beforeEach(() =>
  resetTables(
    "rate_limits",
    "downloads",
    "visitors",
    "gallery_views",
    "photos",
    "galleries",
    "clients",
  ),
);

async function seed() {
  await db.insert(schema.clients).values({
    tenantId: TENANT_1_ID,
    id: CA,
    slug: "acme",
    name: "acme",
    pinHash: await hashPin(CLIENT_PIN),
  });
  for (const [slug, pin] of [
    ["vip", VIP_PIN],
    ["plain", null],
  ] as const) {
    await db.insert(schema.galleries).values({
      tenantId: TENANT_1_ID,
      id: `g-${slug}`,
      driveFolderId: `drive-${slug}`,
      slug,
      title: slug,
      status: "published",
      clientId: CA,
      pinHash: pin ? await hashPin(pin) : null,
      requireEmail: false,
    });
    await db.insert(schema.photos).values({
      tenantId: TENANT_1_ID,
      id: `p-${slug}`,
      galleryId: `g-${slug}`,
      baseName: `IMG_${slug}`,
      driveHighresId: "hr",
      highresBytes: 1,
      sort: 0,
    });
  }
}
async function unlock(slug: string, pin: string) {
  const r = await unlockGallery(
    new Request(`${O}/x`, {
      method: "POST",
      headers,
      body: new URLSearchParams({ pin }),
    }),
    slug,
    e,
    TENANT_1_ID,
  );
  expect(r.status).toBe(303);
  return (r as { setCookie: string }).setCookie.split(";")[0];
}
const state = async (slug: string, cookie: string) =>
  (
    await loadGallery(
      new Request(`${O}/x`, { headers: { ...headers, Cookie: cookie } }),
      slug,
      e,
      TENANT_1_ID,
    )
  ).data.state;

// Under the one-box rule an album PIN that equals the client PIN IS the client
// PIN: guests of one album get every album of the client. The admin saves it
// without a word, while its editor says "an album PIN opens only this album".
const adminEnv = { ...e, ALLOW_DEV_ADMIN: "1" } as Env;

describe("an album PIN never becomes the client's master key", () => {
  it("saving an album PIN equal to the client PIN is refused, or opens only that album", async () => {
    await seed();
    const saved = await galleryAction(
      new Request("http://localhost/admin/g/g-vip", {
        method: "POST",
        body: new URLSearchParams({
          intent: "pin",
          mode: "set",
          pin: CLIENT_PIN,
        }),
      }),
      adminEnv,
      TENANT_1_ID,
      "g-vip",
    );
    if (!saved.ok) return;
    // The owner hands CLIENT_PIN out as "the VIP album's PIN".
    expect(await state("plain", await unlock("vip", CLIENT_PIN))).toBe(
      "locked",
    );
  });
});
