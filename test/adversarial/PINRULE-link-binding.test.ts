import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getDb, schema } from "../../app/db";
import { TENANT_1_ID } from "../../app/lib/constants";
import { hashPin } from "../../app/lib/server/crypto";
import { unlockGallery } from "../../app/lib/server/gallery";
import {
  handleDownloadTokens,
  serveDownload,
} from "../../app/lib/server/downloads";
import { eq } from "drizzle-orm";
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

// "A link dies only when the PIN that opened it changes": this visitor opened
// vip with vip's own PIN, later typed the client PIN on a sibling; vip's links
// are then bound to the client PIN although vip's PIN still holds.
describe("an album-PIN visitor who later enters the client PIN", () => {
  it("keeps vip links while vip's PIN is unchanged", async () => {
    await seed();
    const own = await unlock("vip", VIP_PIN);
    const client = await unlock("plain", CLIENT_PIN);
    const res = await handleDownloadTokens(
      new Request(`${O}/api`, {
        method: "POST",
        headers: {
          ...headers,
          "Content-Type": "application/json",
          Cookie: `${own}; ${client}`,
        },
        body: JSON.stringify({ photoIds: ["p-vip"], variant: "highres" }),
      }),
      "vip",
      e,
      TENANT_1_ID,
    );
    const url = ((await res.json()) as { tokens: { url: string }[] }).tokens[0]!
      .url;
    await db
      .update(schema.clients)
      .set({ pinHash: null })
      .where(eq(schema.clients.id, CA));
    const dl = await serveDownload(
      new Request(`${O}${url}`, { headers }),
      url.replace("/dl/", ""),
      e,
      {
        tenantId: TENANT_1_ID,
      } as never,
    );
    expect(dl.status).toBe(302);
  });
});
