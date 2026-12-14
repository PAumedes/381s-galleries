import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getDb, schema } from "../app/db";
import { TENANT_1_ID as T1 } from "../app/lib/constants";
import { createClient } from "../app/lib/server/clients";
import {
  removeClientLogo,
  saveClientLogo,
  serveClientLogo,
} from "../app/lib/server/client-logo";
import { deleteGallery } from "../app/lib/server/gallery-delete";
import { fillCache } from "../app/lib/server/image-cache";
import { resolveSource } from "../app/lib/server/image-source";
import { serveImage } from "../app/lib/server/images";
import type { DriveClient } from "../app/lib/server/drive-types";
import { resetLogos, saveLogo, serveLogo } from "../app/lib/server/logo";
import { flushR2 } from "../app/lib/server/sync-state";
import { JPEG as JPEG_LOGO, PNG } from "./logo-fixtures";
import { clearCache } from "./support/cache";
import { migrateDb, resetTables } from "./support/d1";
import { recordR2 } from "./support/r2-recorder";
import { ensureTenantB, T2 } from "./support/tenant-public";

/**
 * T7.3 two tenants over ONE bucket: a request on tenant B's host can never
 * produce or read a key outside `t/<B>/`, and legacy (unprefixed) keys are read
 * (never written) for tenant #1 only. Every R2 call is recorded.
 */
const GA = "aaaaaaaa-0000-4000-8000-00000000000a";
const GB = "bbbbbbbb-0000-4000-8000-00000000000b";
const PA = "aaaaaaaa-1111-4111-8111-00000000000a";
const PB = "bbbbbbbb-1111-4111-8111-00000000000b";
const JPEG = new Uint8Array([0xff, 0xd8, 1, 2, 3, 4, 5, 0xff, 0xd9]);
const VERSIONS = JSON.stringify({
  highres: "2026-01-01T00:00:01Z",
  web: "2026-01-01T00:00:02Z",
  ig: null,
  thumb: "2026-01-01T00:00:03Z",
  wm: null,
});
const db = getDb(env);
const under = (t: string) => `t/${t}/`;

function fakeDrive() {
  const calls: string[] = [];
  const drive = {
    async streamFile(id: string) {
      calls.push(id);
      return new Response(JPEG.slice(), {
        status: 200,
        headers: { "Content-Length": String(JPEG.length) },
      });
    },
  } as unknown as DriveClient;
  return { drive, calls };
}

function harness() {
  const rec = recordR2(env.CACHE);
  const e = { ...env, DRIVE_MODE: "google", CACHE: rec.bucket } as Env;
  const waits: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => void waits.push(p) };
  const d = fakeDrive();
  const img = async (
    tenantId: string,
    photoId: string,
    variant = "thumb",
    opts = {},
  ) => {
    const res = await serveImage(
      new Request(`https://x.test/img/${photoId}/${variant}`),
      { photoId, variant },
      e,
      ctx,
      { drive: d.drive, tenantId },
      opts,
    );
    await Promise.all(waits.splice(0));
    return res;
  };
  return { rec, e, d, img };
}

const photoOf = (id: string, fileId: string) => ({
  id,
  driveThumbId: fileId,
  variantVersions: VERSIONS,
});
/** A legacy object that /img would accept as valid for the thumb of `id`. */
async function putLegacy(id: string, fileId: string, key = `${id}/thumb`) {
  const src = resolveSource(photoOf(id, fileId) as never, false, "thumb")!;
  await env.CACHE.put(key, JPEG, {
    httpMetadata: { contentType: "image/jpeg" },
    customMetadata: { fileId: src.fileId, wm: "0", v: src.version },
  });
}

async function seed() {
  for (const [t, g, p, f, slug] of [
    [T1, GA, PA, "th-a", "same"],
    [T2, GB, PB, "th-b", "same"],
  ] as const) {
    await db.insert(schema.galleries).values({
      id: g,
      tenantId: t,
      driveFolderId: "f-" + g,
      slug,
      title: "G",
      status: "published",
      requireEmail: false,
    });
    await db.insert(schema.photos).values({
      id: p,
      tenantId: t,
      galleryId: g,
      baseName: "b",
      driveHighresId: "hr-" + p,
      driveWebId: "web-" + p,
      driveThumbId: f,
      width: 300,
      height: 200,
      sort: 1,
      variantVersions: VERSIONS,
    });
  }
}

beforeAll(async () => {
  await migrateDb();
  await ensureTenantB();
});
beforeEach(async () => {
  await resetTables(
    "settings",
    "photo_versions",
    "photos",
    "galleries",
    "clients",
  );
  await clearCache();
  await seed();
});

describe("T7.3 /img keys", () => {
  it("tenant B fills and reads only under t/<B>/ and exposes no key", async () => {
    const h = harness();
    const first = await h.img(T2, PB);
    expect(first.status).toBe(200);
    expect(h.d.calls).toEqual(["th-b"]);
    expect((await h.img(T2, PB)).status).toBe(200);
    expect(h.d.calls).toEqual(["th-b"]); // second one is a hit
    expect(h.rec.calls.length).toBeGreaterThan(0);
    for (const c of h.rec.calls) expect(c.key.startsWith(under(T2))).toBe(true);
    expect((await env.CACHE.list()).objects.map((o) => o.key)).toEqual([
      `${under(T2)}${PB}/thumb`,
    ]);
    const headers = [...first.headers.entries()].join("|");
    expect(headers).not.toContain("t/");
    expect(headers).not.toContain(T2);
  });

  it("tenant B never reads a legacy key, even a valid one for its own photo id", async () => {
    await putLegacy(PB, "th-b");
    const h = harness();
    expect((await h.img(T2, PB)).status).toBe(200);
    expect(h.d.calls).toEqual(["th-b"]); // legacy ignored: Drive was asked
    for (const c of h.rec.calls) expect(c.key.startsWith(under(T2))).toBe(true);
  });

  it("tenant #1 reads the legacy key when the new one is missing (no Drive, no write)", async () => {
    await putLegacy(PA, "th-a");
    const h = harness();
    const res = await h.img(T1, PA);
    expect(res.status).toBe(200);
    expect(h.d.calls).toEqual([]);
    expect(h.rec.calls.map((c) => `${c.op} ${c.key}`)).toEqual([
      `get ${under(T1)}${PA}/thumb`,
      `get ${PA}/thumb`,
    ]);
  });

  it("tenant #1 prefers the new key over the legacy one", async () => {
    await putLegacy(PA, "th-a");
    await env.CACHE.put(
      `${under(T1)}${PA}/thumb`,
      new Uint8Array([0xff, 0xd8, 9, 9, 0xff, 0xd9]),
      {
        httpMetadata: { contentType: "image/jpeg" },
        customMetadata: {
          fileId: "th-a",
          wm: "0",
          v: resolveSource(photoOf(PA, "th-a") as never, false, "thumb")!
            .version,
        },
      },
    );
    const h = harness();
    const res = await h.img(T1, PA);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(
      new Uint8Array([0xff, 0xd8, 9, 9, 0xff, 0xd9]),
    );
    expect(h.rec.calls.map((c) => c.key)).toEqual([`${under(T1)}${PA}/thumb`]);
  });

  it("tenant #1 writes the NEW key only, also when a stale legacy object exists", async () => {
    await env.CACHE.put(`${PA}/thumb`, JPEG, {
      customMetadata: { fileId: "old-file", wm: "0", v: "x" },
    });
    const h = harness();
    expect((await h.img(T1, PA)).status).toBe(200);
    expect(h.d.calls).toEqual(["th-a"]);
    const puts = h.rec.calls.filter((c) => c.op === "put").map((c) => c.key);
    expect(puts).toEqual([`${under(T1)}${PA}/thumb`]);
  });

  it("the admin preview uses the tenant's keys too", async () => {
    const h = harness();
    expect((await h.img(T2, PB, "thumb", { admin: true })).status).toBe(200);
    for (const c of h.rec.calls) expect(c.key.startsWith(under(T2))).toBe(true);
  });
});

describe("T7.3 cache fill (warm)", () => {
  const warmPhoto = (id: string) =>
    ({
      ...photoOf(id, "th-x"),
      proofing: false,
    }) as never;

  it("B fills under its prefix; a valid legacy key of the same id is not 'cached' for B", async () => {
    await putLegacy(PB, "th-x");
    const h = harness();
    expect(await fillCache(h.e, T2, warmPhoto(PB), "thumb", h.d.drive)).toBe(
      "filled",
    );
    for (const c of h.rec.calls) expect(c.key.startsWith(under(T2))).toBe(true);
  });

  it("tenant #1 counts a valid legacy key as cached and writes nothing", async () => {
    await putLegacy(PA, "th-x");
    const h = harness();
    expect(await fillCache(h.e, T1, warmPhoto(PA), "thumb", h.d.drive)).toBe(
      "cached",
    );
    expect(h.rec.calls.filter((c) => c.op === "put")).toEqual([]);
    expect(h.d.calls).toEqual([]);
  });

  it("tenant #1 without any key writes the new one", async () => {
    const h = harness();
    expect(await fillCache(h.e, T1, warmPhoto(PA), "thumb", h.d.drive)).toBe(
      "filled",
    );
    expect(h.rec.calls.filter((c) => c.op === "put").map((c) => c.key)).toEqual(
      [`${under(T1)}${PA}/thumb`],
    );
  });

  it("a blank or malformed tenant fails before any R2 call", async () => {
    const h = harness();
    for (const bad of ["", "..", "a/b"])
      await expect(
        fillCache(h.e, bad, warmPhoto(PA), "thumb", h.d.drive),
      ).rejects.toThrow();
    expect(h.rec.calls).toEqual([]);
    expect(h.d.calls).toEqual([]);
  });
});

describe("T7.3 deletes", () => {
  it("flushR2 for B names only B's keys; for #1 both the new and the legacy ones", async () => {
    const hb = harness();
    await flushR2(hb.e, T2, () => {}, ["x1", "x2/v2"]);
    expect(hb.rec.calls.length).toBe(6);
    for (const c of hb.rec.calls)
      expect(c.key.startsWith(under(T2))).toBe(true);
    const ha = harness();
    await flushR2(ha.e, T1, () => {}, ["x1"]);
    expect(ha.rec.calls.map((c) => c.key).sort()).toEqual(
      [
        ...["thumb", "view-sm", "view-lg"].map((v) => `${under(T1)}x1/${v}`),
        ...["thumb", "view-sm", "view-lg"].map((v) => `x1/${v}`),
      ].sort(),
    );
  });

  it("deleting B's gallery removes only B's keys and never lists", async () => {
    const h = harness();
    for (const [t, p] of [
      [T1, PA],
      [T2, PB],
    ] as const)
      for (const v of ["thumb", "view-sm", "view-lg"])
        await env.CACHE.put(`${under(t)}${p}/${v}`, JPEG);
    await env.CACHE.put(`${PB}/thumb`, JPEG); // a legacy key under B's photo id
    h.rec.reset();
    expect(await deleteGallery(h.e, T2, GB)).toBe("deleted");
    expect(h.rec.calls.length).toBe(3);
    for (const c of h.rec.calls) {
      expect(c.op).toBe("delete");
      expect(c.key.startsWith(under(T2))).toBe(true);
    }
    const left = (await env.CACHE.list()).objects.map((o) => o.key).sort();
    expect(left).toEqual(
      [
        `${PB}/thumb`, // B never had legacy keys: never touched by B
        ...["thumb", "view-lg", "view-sm"].map((v) => `${under(T1)}${PA}/${v}`),
      ].sort(),
    );
  });

  it("deleting tenant #1's gallery also removes its legacy keys", async () => {
    const h = harness();
    for (const v of ["thumb", "view-sm", "view-lg"]) {
      await env.CACHE.put(`${PA}/${v}`, JPEG);
      await env.CACHE.put(`${under(T1)}${PA}/${v}`, JPEG);
    }
    expect(await deleteGallery(h.e, T1, GA)).toBe("deleted");
    expect((await env.CACHE.list()).objects).toEqual([]);
  });
});

describe("T7.3 logos", () => {
  const req = (p: string) => new Request(`https://x.test${p}`);

  it("B's studio logo lives under t/<B>/brand/ and is served from there", async () => {
    const h = harness();
    expect((await saveLogo(h.e, T2, "on-light", PNG)).ok).toBe(true);
    const keys = (await env.CACHE.list()).objects.map((o) => o.key);
    expect(keys).toHaveLength(1);
    expect(keys[0].startsWith(`${under(T2)}brand/logo-on-light-`)).toBe(true);
    const res = await serveLogo(
      req("/brand/logo/on-light"),
      "on-light",
      h.e,
      T2,
    );
    expect(res.status).toBe(200);
    await resetLogos(h.e, T2);
    expect((await env.CACHE.list()).objects).toEqual([]);
    for (const c of h.rec.calls) expect(c.key.startsWith(under(T2))).toBe(true);
  });

  it("tenant #1: a legacy logo object is still served; saving writes the new key and drops the legacy one", async () => {
    const h = harness();
    await saveLogo(h.e, T1, "on-light", PNG);
    const [newKey] = (await env.CACHE.list()).objects.map((o) => o.key);
    expect(newKey.startsWith(`${under(T1)}brand/logo-on-light-`)).toBe(true);
    // Simulate production before the copy: the same object under the legacy key only.
    const obj = (await env.CACHE.get(newKey))!;
    const legacy = newKey.slice(under(T1).length);
    await env.CACHE.put(legacy, await obj.arrayBuffer(), {
      httpMetadata: obj.httpMetadata,
      customMetadata: obj.customMetadata,
    });
    await env.CACHE.delete(newKey);
    const res = await serveLogo(
      req("/brand/logo/on-light"),
      "on-light",
      h.e,
      T1,
    );
    expect(res.status).toBe(200);
    // Replacing it removes the old (legacy) object and writes only new keys.
    h.rec.reset();
    await saveLogo(h.e, T1, "on-light", JPEG_LOGO);
    expect(
      (await env.CACHE.list()).objects.every((o) =>
        o.key.startsWith(under(T1)),
      ),
    ).toBe(true);
    expect(
      h.rec.calls
        .filter((c) => c.op === "put")
        .every((c) => c.key.startsWith(under(T1))),
    ).toBe(true);
    expect(await env.CACHE.get(legacy)).toBeNull();
  });

  it("tenant B never serves a legacy logo object", async () => {
    const h = harness();
    await saveLogo(h.e, T2, "on-light", PNG);
    const [key] = (await env.CACHE.list()).objects.map((o) => o.key);
    const obj = (await env.CACHE.get(key))!;
    const legacy = key.slice(under(T2).length);
    await env.CACHE.put(legacy, await obj.arrayBuffer(), {
      httpMetadata: obj.httpMetadata,
      customMetadata: obj.customMetadata,
    });
    await env.CACHE.delete(key);
    h.rec.reset();
    const res = await serveLogo(
      req("/brand/logo/on-light"),
      "on-light",
      h.e,
      T2,
    );
    expect(res.status).toBe(404);
    for (const c of h.rec.calls) expect(c.key.startsWith(under(T2))).toBe(true);
  });

  it("client logos are per tenant prefix", async () => {
    const h = harness();
    const c = await createClient(h.e, T2, { name: "Acme" });
    expect((await saveClientLogo(h.e, T2, c.id, PNG)).ok).toBe(true);
    const [key] = (await env.CACHE.list()).objects.map((o) => o.key);
    expect(key.startsWith(`${under(T2)}brand/client-logo-${c.id}-`)).toBe(true);
    const v = key.split("-").pop();
    const res = await serveClientLogo(
      req(`/brand/client-logo/${c.slug}?v=${v}`),
      h.e,
      T2,
      c.slug,
    );
    expect(res.status).toBe(200);
    expect(await removeClientLogo(h.e, T2, c.id)).toBe(true);
    expect((await env.CACHE.list()).objects).toEqual([]);
    for (const k of h.rec.calls) expect(k.key.startsWith(under(T2))).toBe(true);
  });
});
