import { ctxOf } from "./support/tenant-public";
import { TENANT_1_ID } from "../app/lib/constants";
import { env } from "cloudflare:workers";
import { RouterContextProvider } from "react-router";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getDb, schema } from "../app/db";
import { hashPin } from "../app/lib/server/crypto";
import { loadGallery, unlockGallery } from "../app/lib/server/gallery";
import { galleryAction } from "../app/lib/server/gallery-route";
import { migrateDb, resetTables } from "./support/d1";

// T6.54 (4)+(6): which PIN the gate asks for, what each entry does, and the
// answer a wrong PIN gets. Client PIN first, then the album's own (T6.52).
const e = { ...env, DRIVE_MODE: "mock" } as Env;
const db = getDb(env);
const ORIGIN = "https://gallery.381studios.ar";
const CID = "cccccccc-0000-0000-0000-00000000000a";
const CLIENT_PIN = "client-pin-1";
const OWN_PIN = "own-album-pin";
const IP = "203.0.113.9";

let clientHash = "";
let ownHash = "";
beforeAll(async () => {
  await migrateDb();
  clientHash = await hashPin(CLIENT_PIN);
  ownHash = await hashPin(OWN_PIN);
});
beforeEach(() =>
  resetTables("rate_limits", "gallery_views", "photos", "galleries", "clients"),
);

async function seed(opts: { clientPin?: boolean; ownPin?: boolean }) {
  await db.insert(schema.clients).values({
    tenantId: TENANT_1_ID,
    id: CID,
    slug: "acme",
    name: "Acme",
    pinHash: opts.clientPin ? clientHash : null,
  });
  await db.insert(schema.galleries).values({
    tenantId: TENANT_1_ID,
    id: "g1",
    driveFolderId: "drive-1",
    slug: "boda",
    title: "Boda",
    status: "published",
    clientId: CID,
    pinHash: opts.ownPin ? ownHash : null,
  });
  await db.insert(schema.photos).values({
    tenantId: TENANT_1_ID,
    id: "p1",
    galleryId: "g1",
    baseName: "IMG_1",
    driveHighresId: "hr",
    driveWebId: "web",
    driveThumbId: "th",
    sort: 0,
    width: 3000,
    height: 2000,
  });
}
const post = (pin: string, cookie = "", extra: Record<string, string> = {}) =>
  new Request(`${ORIGIN}/acme/boda`, {
    method: "POST",
    headers: {
      ...(cookie ? { Cookie: cookie } : {}),
      "Content-Type": "application/x-www-form-urlencoded",
      "CF-Connecting-IP": IP,
      "Sec-Fetch-Site": "same-origin",
    },
    body: new URLSearchParams({ pin, ...extra }).toString(),
  });
const get = (cookie = "") =>
  new Request(`${ORIGIN}/acme/boda`, {
    headers: { ...(cookie ? { Cookie: cookie } : {}), "CF-Connecting-IP": IP },
  });
const pair = (setCookie: string | undefined) => setCookie!.split(";")[0];
const gate = async (cookie = "") =>
  (await loadGallery(get(cookie), "boda", e, TENANT_1_ID)).data;

describe("T6.54 (4) one gate, whichever PIN opens the album", () => {
  it("the gate and a refusal never say which PIN there is", async () => {
    await seed({ clientPin: true, ownPin: true });
    const locked = await gate();
    expect(Object.keys(locked).sort()).toEqual([
      "palette",
      "slug",
      "state",
      "title",
    ]);
    expect(
      await unlockGallery(post("nope"), "boda", e, TENANT_1_ID, "acme"),
    ).toEqual({ status: 400, attempt: 0 });
  });

  it.each([
    ["client", CLIENT_PIN],
    ["album", OWN_PIN],
  ])("one entry of the %s PIN opens the album", async (_which, pin) => {
    await seed({ clientPin: true, ownPin: true });
    const r = await unlockGallery(post(pin), "boda", e, TENANT_1_ID, "acme");
    expect(r.status).toBe(303);
    const c = pair((r as { setCookie: string }).setCookie);
    expect((await gate(c)).state).toBe("open");
  });

  it("wrong PINs are still throttled, even before the right one", async () => {
    await seed({ clientPin: true, ownPin: true });
    for (let i = 0; i < 5; i++)
      expect(
        await unlockGallery(post("nope-" + i), "boda", e, TENANT_1_ID),
      ).toEqual({ status: 400, attempt: 0 });
    expect(
      (await unlockGallery(post(CLIENT_PIN), "boda", e, TENANT_1_ID)).status,
    ).toBe(429);
  });

  it("the locked payload leaks nothing new: no hash, no Drive id, no client name", async () => {
    await seed({ clientPin: true, ownPin: true });
    const text = JSON.stringify(await gate());
    for (const secret of ["pbkdf2", "drive-1", "Acme", "IMG_1"])
      expect(text).not.toContain(secret);
  });
});

describe("T6.54 (6) the gate's answer to a wrong PIN", () => {
  const act = async (
    pin: string,
    extra: Record<string, string> = {},
    lang = "",
  ) => {
    const req = post(pin, lang ? `lang=${lang}` : "", extra);
    const res = (await galleryAction(
      { request: req, context: ctxOf(TENANT_1_ID) },
      { album: "boda", client: "acme" },
      e,
    )) as {
      data: { error: string; attempt: number };
      init: { status: number };
    };
    return res;
  };

  it("first wrong PIN: attempt 1 (ES)", async () => {
    await seed({ clientPin: true, ownPin: true });
    const r = await act("nope");
    expect(r.init.status).toBe(400);
    expect(r.data.attempt).toBe(1);
    expect(r.data.error).toBe("PIN incorrecto (intento 1)");
  });

  it("the posted attempt counter continues: 3 -> 4, in EN", async () => {
    await seed({ ownPin: true });
    const r = await act("nope", { attempt: "3" }, "en");
    expect(r.data.attempt).toBe(4);
    expect(r.data.error).toBe("Wrong PIN (attempt 4)");
  });

  it("a forged counter is ignored (negative, over 4 digits, garbage) and a real one is never clamped", async () => {
    await seed({ ownPin: true });
    expect((await act("x", { attempt: "-5" })).data.attempt).toBe(1);
    expect((await act("x", { attempt: "99999999999" })).data.attempt).toBe(1);
    expect((await act("x", { attempt: "abc" })).data.attempt).toBe(1);
    expect((await act("x", { attempt: "250" })).data.attempt).toBe(251);
  });

  it("a throttled attempt still answers with a fresh counter and the throttle text", async () => {
    await seed({ ownPin: true });
    for (let i = 0; i < 5; i++) await act("nope");
    const r = await act("nope", { attempt: "5" });
    expect(r.init.status).toBe(429);
    expect(r.data.attempt).toBe(6);
    expect(r.data.error).toMatch(/Demasiados intentos/);
  });

  it("the action takes its tenant from the router context and fails closed without one", async () => {
    await expect(
      galleryAction(
        { request: post("1", ""), context: new RouterContextProvider() },
        { album: "boda" },
        e,
      ),
    ).rejects.toThrow();
  });
});

describe("T6.54 the gate form body is parsed once", () => {
  it("a refused attempt reads the body one time (no clone, no second formData)", async () => {
    await seed({ ownPin: true });
    const req = post("nope", "", { attempt: "7" });
    let reads = 0;
    const read = req.formData.bind(req);
    req.formData = () => {
      reads++;
      return read();
    };
    const clone = req.clone.bind(req);
    let clones = 0;
    req.clone = () => {
      clones++;
      return clone();
    };
    const res = (await galleryAction(
      { request: req, context: ctxOf(TENANT_1_ID) },
      { album: "boda" },
      e,
    )) as {
      data: { attempt: number };
    };
    expect(res.data.attempt).toBe(8);
    expect(reads).toBe(1);
    expect(clones).toBe(0);
  });
});
