import { env } from "cloudflare:workers";
import { applyD1Migrations } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { TENANT_1_ID } from "../app/lib/constants";
import { clientAction, clientEditData } from "../app/lib/server/admin-clients";
import { clientsListData } from "../app/lib/server/admin-clients";
import { galleryAction } from "../app/lib/server/admin-galleries";
import { loadGalleryEdit } from "../app/lib/server/admin-galleries/edit";
import { loadWizard } from "../app/lib/server/admin-wizard";
import { b64urlDecode, hkdfBytes, verifyPin } from "../app/lib/server/crypto";
import { tokenKeyBytes } from "../app/lib/server/crypto";
import { loadClientPage } from "../app/lib/server/client-page";
import { loadGallery, unlockGallery } from "../app/lib/server/gallery";
import { galleryLoader } from "../app/lib/server/gallery-route";
import { loadHome } from "../app/lib/server/home";
import { openPinCopy, sealPinCopy } from "../app/lib/server/token-crypto";
import { headers as clientHeaders } from "../app/routes/admin.clients.$id";
import { headers as galleryHeaders } from "../app/routes/admin.g.$id";
import { cardData } from "../app/routes/admin.g.$id.card";
import { csvResponse } from "../app/routes/admin.g.$id.activity-csv";
import { previewData } from "../app/routes/admin.g.$id.preview";
import { testMigrations } from "./support/d1";
import { resetTables } from "./support/d1";
import { ctxOf, ensureTenantB, T2 } from "./support/tenant-public";

// Admin "show the current PIN": an encrypted copy next to the PBKDF2 hash.
const e = { ...env, DRIVE_MODE: "mock", ALLOW_DEV_ADMIN: "1" } as Env;
const T1 = TENANT_1_ID;
const KEY = e.TOKEN_KEY;
const OTHER_KEY = "mQ3Zr1c0m7m2m2s9m0qfQm1m8m3Zk6h1m5r8m4n2b7c=";
const GALLERY_PIN = "zebra-91827364";
const CLIENT_PIN = "okapi-55443322";
const ORIGIN = "https://gallery.381studios.ar";
const SEAL_FAILED =
  "pin copy: encryption failed, PIN saved without a readable copy";

const run = (sql: string, ...b: unknown[]) =>
  env.DB.prepare(sql)
    .bind(...b)
    .run();
const row = (table: "galleries" | "clients", id: string) =>
  env.DB.prepare(`SELECT pin_hash, pin_enc FROM ${table} WHERE id = ?1`)
    .bind(id)
    .first<{ pin_hash: string | null; pin_enc: string | null }>();

const triggers = async () =>
  (
    await env.DB.prepare(
      "SELECT name, sql FROM sqlite_master WHERE type = 'trigger' ORDER BY name",
    ).all()
  ).results;

let before: unknown[] = [];
beforeAll(async () => {
  const all = testMigrations();
  const at = all.findIndex((m) => m.name.startsWith("0032_"));
  await applyD1Migrations(env.DB, at < 0 ? all : all.slice(0, at));
  before = await triggers();
  await applyD1Migrations(env.DB, all);
  await ensureTenantB();
});

async function addClient(id: string, slug: string, tenant = T1) {
  await run(
    "INSERT INTO clients (id, slug, name, tenant_id) VALUES (?1, ?2, ?2, ?3)",
    id,
    slug,
    tenant,
  );
}
async function addGallery(
  id: string,
  slug: string,
  tenant = T1,
  clientId: string | null = null,
) {
  await run(
    "INSERT INTO galleries (id, drive_folder_id, slug, title, status, client_id, tenant_id) VALUES (?1, ?2, ?3, ?3, 'published', ?4, ?5)",
    id,
    `folder-${id}`,
    slug,
    clientId,
    tenant,
  );
}

beforeEach(async () => {
  await resetTables("rate_limits", "gallery_views", "galleries", "clients");
  await addClient("c1", "acme");
  await addClient("c2", "beta", T2);
  await addGallery("g1", "boda", T1, "c1");
  await addGallery("g2", "other");
  await addGallery("g3", "far", T2);
});

const post = (body: Record<string, string>) =>
  new Request("http://localhost/admin/x", {
    method: "POST",
    body: new URLSearchParams(body),
  });
const get = () => new Request("http://localhost/admin/x");
const setGalleryPin = (pin: string, env_: Env = e, id = "g1") =>
  galleryAction(post({ intent: "pin", mode: "set", pin }), env_, T1, id);
const removeGalleryPin = () =>
  galleryAction(post({ intent: "pin", mode: "remove" }), e, T1, "g1");
const setClientPin = (pin: string, env_: Env = e) =>
  clientAction(post({ intent: "pinSet", pin }), env_, T1, "c1");
const shownGallery = async (id = "g1", tenant = T1, env_: Env = e) =>
  (await loadGalleryEdit(env_, tenant, id))!.gallery;
const shownClient = async (env_: Env = e) =>
  (await clientEditData(get(), env_, T1, "c1")).client;

describe("migration 0032 pin copy", () => {
  it("adds a nullable pin_enc to galleries and clients", async () => {
    for (const t of ["galleries", "clients"]) {
      const col = await env.DB.prepare(
        `SELECT "notnull" AS nn, dflt_value AS d FROM pragma_table_info('${t}') WHERE name = 'pin_enc'`,
      ).first();
      expect(col, t).toEqual({ nn: 0, d: null });
    }
  });
  it("leaves every trigger as it was", async () => {
    expect(before.length).toBeGreaterThan(0);
    expect(await triggers()).toEqual(before);
  });
});

describe("pin copy encryption", () => {
  const ref = {
    tenantId: T1,
    table: "galleries" as const,
    rowId: "g1",
    pinHash: "hash-1",
  };
  const seal = () => sealPinCopy("123456", KEY, ref);

  it("round-trips, is not the plaintext and uses a fresh iv", async () => {
    const [a, b] = [await seal(), await seal()];
    expect(a).not.toContain("123456");
    expect(a).not.toBe(b);
    expect(await openPinCopy(a, KEY, ref)).toBe("123456");
  });

  it.each([
    ["another tenant", { tenantId: T2 }],
    ["another table", { table: "clients" as const }],
    ["another row", { rowId: "g2" }],
    ["another hash", { pinHash: "hash-2" }],
  ])("cannot be opened for %s", async (_, other) => {
    await expect(
      openPinCopy(await seal(), KEY, { ...ref, ...other }),
    ).rejects.toThrow();
  });

  it("refuses a tampered, malformed or foreign-key value", async () => {
    const [v, iv, ct] = (await seal()).split(".");
    const flipped = (ct![0] === "A" ? "B" : "A") + ct!.slice(1);
    for (const bad of [
      `${v}.${iv}.${flipped}`,
      `v9.${iv}.${ct}`,
      `${iv}.${ct}`,
      `${v}.${iv}.${ct}.x`,
      "",
      "garbage",
    ])
      await expect(openPinCopy(bad, KEY, ref), bad).rejects.toThrow();
    await expect(openPinCopy(await seal(), OTHER_KEY, ref)).rejects.toThrow();
  });

  it("does not use the derivation label of the Google tokens", async () => {
    const [, iv, ct] = (await seal()).split(".");
    const bytes = await hkdfBytes(
      tokenKeyBytes(KEY),
      `381s-galleries/token-key/v2/tenant/${T1}`,
    );
    const key = await crypto.subtle.importKey("raw", bytes, "AES-GCM", false, [
      "decrypt",
    ]);
    await expect(
      crypto.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: b64urlDecode(iv!),
          additionalData: new TextEncoder().encode(
            `${T1}\ngalleries\ng1\nhash-1`,
          ),
        },
        key,
        b64urlDecode(ct!),
      ),
    ).rejects.toThrow();
  });
});

describe("writers keep hash and copy in step", () => {
  it("gallery: set, change, remove", async () => {
    for (const pin of [GALLERY_PIN, "changed-123"]) {
      await setGalleryPin(pin);
      const r = (await row("galleries", "g1"))!;
      expect(await verifyPin(pin, r.pin_hash!)).toBe(true);
      expect(r.pin_enc).not.toContain(pin);
      expect((await shownGallery()).pin).toBe(pin);
    }
    await removeGalleryPin();
    expect(await row("galleries", "g1")).toEqual({
      pin_hash: null,
      pin_enc: null,
    });
    expect(await shownGallery()).toMatchObject({ hasPin: false, pin: null });
  });

  it("client: set, change, remove", async () => {
    for (const pin of [CLIENT_PIN, "changed-456"]) {
      await setClientPin(pin);
      const r = (await row("clients", "c1"))!;
      expect(await verifyPin(pin, r.pin_hash!)).toBe(true);
      expect((await shownClient()).pin).toBe(pin);
    }
    await clientAction(post({ intent: "pinRemove" }), e, T1, "c1");
    expect(await row("clients", "c1")).toEqual({
      pin_hash: null,
      pin_enc: null,
    });
    expect(await shownClient()).toMatchObject({ hasPin: false, pin: null });
  });

  it("a refused PIN changes neither", async () => {
    await setGalleryPin(GALLERY_PIN);
    const was = await row("galleries", "g1");
    await setGalleryPin("x");
    expect(await row("galleries", "g1")).toEqual(was);
  });

  it("moving the album to another client keeps its PIN readable", async () => {
    await setGalleryPin(GALLERY_PIN);
    await run("UPDATE galleries SET client_id = NULL WHERE id = 'g1'");
    expect((await shownGallery()).pin).toBe(GALLERY_PIN);
  });
});

describe("what the admin cannot read", () => {
  it("legacy rows (hash, no copy) have a PIN but nothing to show", async () => {
    await run("UPDATE galleries SET pin_hash = 'old' WHERE id = 'g1'");
    await run("UPDATE clients SET pin_hash = 'old' WHERE id = 'c1'");
    expect(await shownGallery()).toMatchObject({ hasPin: true, pin: null });
    expect(await shownClient()).toMatchObject({ hasPin: true, pin: null });
  });

  it("a copy whose hash changed under it (rollback to old code) is not shown", async () => {
    await setGalleryPin(GALLERY_PIN);
    await run("UPDATE galleries SET pin_hash = 'newer' WHERE id = 'g1'");
    expect((await shownGallery()).pin).toBeNull();
  });

  it("a copy left without a hash is not shown", async () => {
    await setGalleryPin(GALLERY_PIN);
    await run("UPDATE galleries SET pin_hash = NULL WHERE id = 'g1'");
    expect((await shownGallery()).pin).toBeNull();
  });

  it.each([
    ["another gallery of the tenant", "g2", T1],
    ["a gallery of another tenant", "g3", T2],
  ])("hash and copy pasted into %s show nothing", async (_, id, tenant) => {
    await setGalleryPin(GALLERY_PIN);
    await run(
      "UPDATE galleries SET pin_hash = s.pin_hash, pin_enc = s.pin_enc FROM galleries AS s WHERE s.id = 'g1' AND galleries.id = ?1",
      id,
    );
    expect(await shownGallery(id, tenant)).toMatchObject({
      hasPin: true,
      pin: null,
    });
  });

  it("another tenant cannot load the gallery or the client at all", async () => {
    await setGalleryPin(GALLERY_PIN);
    expect(await loadGalleryEdit(e, T2, "g1")).toBeNull();
    await expect(clientEditData(get(), e, T2, "c1")).rejects.toMatchObject({
      status: 404,
    });
  });

  it("after TOKEN_KEY changes nothing is shown and the PIN still verifies", async () => {
    await setGalleryPin(GALLERY_PIN);
    await setClientPin(CLIENT_PIN);
    const rotated = { ...e, TOKEN_KEY: OTHER_KEY } as Env;
    expect((await shownGallery("g1", T1, rotated)).pin).toBeNull();
    expect((await shownClient(rotated)).pin).toBeNull();
    const r = (await row("galleries", "g1"))!;
    expect(await verifyPin(GALLERY_PIN, r.pin_hash!)).toBe(true);
  });

  it("an unusable TOKEN_KEY never blocks setting a PIN, clears the old copy and logs a generic error", async () => {
    const logs = ["log", "warn", "error", "info", "debug"].map((m) =>
      vi.spyOn(console, m as "log").mockImplementation(() => {}),
    );
    const broken = { ...e, TOKEN_KEY: "bad" } as Env;
    await setGalleryPin("first-pin-1");
    await setClientPin("first-pin-2");
    const sealed = [
      (await row("galleries", "g1"))!.pin_enc!,
      (await row("clients", "c1"))!.pin_enc!,
    ];
    const error = logs[2]!;
    expect(error).not.toHaveBeenCalled();
    await setGalleryPin(GALLERY_PIN, broken);
    await setClientPin(CLIENT_PIN, broken);
    const r = (await row("galleries", "g1"))!;
    expect(await verifyPin(GALLERY_PIN, r.pin_hash!)).toBe(true);
    expect(r.pin_enc).toBeNull();
    expect((await row("clients", "c1"))!.pin_enc).toBeNull();
    expect(error.mock.calls).toEqual([[SEAL_FAILED], [SEAL_FAILED]]);
    const logged = JSON.stringify(logs.map((s) => s.mock.calls));
    for (const s of [GALLERY_PIN, CLIENT_PIN, r.pin_hash!, ...sealed])
      expect(logged).not.toContain(s);
    logs.forEach((s) => s.mockRestore());
  });
});

describe("the PIN stays in the two admin pages", () => {
  async function secrets() {
    await setGalleryPin(GALLERY_PIN);
    await setClientPin(CLIENT_PIN);
    const g = (await row("galleries", "g1"))!;
    const c = (await row("clients", "c1"))!;
    return [
      GALLERY_PIN,
      CLIENT_PIN,
      g.pin_enc!,
      c.pin_enc!,
      "pinEnc",
      "pin_enc",
    ];
  }
  const clean = (label: string, payload: unknown, banned: string[]) => {
    const text =
      typeof payload === "string" ? payload : JSON.stringify(payload);
    expect(text.length, label).toBeGreaterThan(2);
    for (const s of banned) expect(text, label).not.toContain(s);
  };

  it("public loaders and home/client pages never carry it", async () => {
    const banned = await secrets();
    await run("UPDATE galleries SET show_on_home = 1");
    const req = (path: string) => new Request(`${ORIGIN}/${path}`);
    const locked = await galleryLoader(
      { request: req("acme/boda"), context: ctxOf(T1) } as never,
      { client: "acme", album: "boda" },
      e,
    );
    clean("locked gallery", locked, banned);
    clean("home", await loadHome(e, T1), banned);
    clean("client page", await loadClientPage(e, T1, "acme"), banned);
    // Both PINs typed, one after the other: the open album's payload.
    const unlock = async (pin: string, cookie: string) => {
      const r = await unlockGallery(
        new Request(`${ORIGIN}/acme/boda`, {
          method: "POST",
          headers: { Cookie: cookie, "Sec-Fetch-Site": "same-origin" },
          body: new URLSearchParams({ pin }),
        }),
        "boda",
        e,
        T1,
        "acme",
      );
      expect(r.status).toBe(303);
      return r.status === 303 ? r.setCookie!.split(";")[0]! : "";
    };
    const first = await unlock(CLIENT_PIN, "");
    const second = await unlock(GALLERY_PIN, first);
    const open = await loadGallery(
      new Request(`${ORIGIN}/acme/boda`, {
        headers: { Cookie: `${first}; ${second}` },
      }),
      "boda",
      e,
      T1,
    );
    expect(open.data.state).toBe("open");
    clean("open gallery", open.data, banned);
  });

  it("other admin payloads, the card, the preview and the CSV never carry it", async () => {
    const banned = await secrets();
    clean("clients list", await clientsListData(get(), e, T1), banned);
    clean("wizard", await loadWizard(get(), e, T1), banned);
    clean("card", await cardData(get(), e, "g1", T1), banned);
    clean("preview", await previewData(get(), e, "g1", T1), banned);
    clean("csv", await (await csvResponse(get(), e, "g1", T1)).text(), banned);
  });

  it("the editor and client page carry the plaintext, never the ciphertext", async () => {
    const [, , gEnc, cEnc] = await secrets();
    const pages = JSON.stringify([
      await loadGalleryEdit(e, T1, "g1"),
      await clientEditData(get(), e, T1, "c1"),
    ]);
    expect(pages).toContain(GALLERY_PIN);
    expect(pages).toContain(CLIENT_PIN);
    expect(pages).not.toContain(gEnc);
    expect(pages).not.toContain(cEnc);
  });

  it("both pages are private, no-store", () => {
    for (const h of [galleryHeaders, clientHeaders])
      expect(h()["Cache-Control"]).toBe("private, no-store");
  });
});
