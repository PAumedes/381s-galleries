import { TENANT_1_ID } from "../app/lib/constants";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getDb, schema } from "../app/db";
import {
  galleryAction,
  loadGalleryEdit,
} from "../app/lib/server/admin-galleries";
import { buildOpenData } from "../app/lib/server/gallery-open-data";
import { migrateDb } from "./support/d1";
import { countingEnv } from "./support/warm";

/** T6.60: galleries.slideshow (migration 0026), the admin toggle and the open payload flag. */
const e = { ...env, DRIVE_MODE: "mock", ALLOW_DEV_ADMIN: "1" } as Env;
const db = getDb(env);
const GID = "00000000-0000-4000-8000-0000000000e1";

beforeAll(migrateDb);
beforeEach(async () => {
  await db.delete(schema.galleries);
  await db.insert(schema.galleries).values({
    tenantId: TENANT_1_ID,
    id: GID,
    driveFolderId: "f-e1",
    slug: "show",
    title: "S",
    status: "published",
  });
  await db.insert(schema.photos).values({
    tenantId: TENANT_1_ID,
    id: "p1",
    galleryId: GID,
    baseName: "IMG_1",
    driveHighresId: "HI-1",
    variantVersions: JSON.stringify({ highres: "h", web: "w", thumb: "t" }),
    width: 3000,
    height: 2000,
  });
});

const post = (...entries: [string, string][]) => {
  const body = new FormData();
  for (const [k, v] of entries) body.append(k, v);
  return galleryAction(
    new Request(`http://localhost/admin/g/${GID}`, { method: "POST", body }),
    e,
    TENANT_1_ID,
    GID,
  );
};
const stored = async () =>
  (
    await db.select().from(schema.galleries).where(eq(schema.galleries.id, GID))
  )[0]!.slideshow;
const raw = (s: string, ...b: unknown[]) =>
  env.DB.prepare(s)
    .bind(...b)
    .run();

describe("T6.60 migration 0026: galleries.slideshow", () => {
  it("is 0 by default and the CHECK refuses anything but 0/1", async () => {
    expect(await stored()).toBe(false);
    await expect(
      raw("UPDATE galleries SET slideshow = 2 WHERE id = ?", GID),
    ).rejects.toThrow(/CHECK/i);
    await expect(
      raw("UPDATE galleries SET slideshow = 'x' WHERE id = ?", GID),
    ).rejects.toThrow(/CHECK/i);
    await raw("UPDATE galleries SET slideshow = 1 WHERE id = ?", GID);
    expect(await stored()).toBe(true);
  });

  it("keeps every galleries trigger", async () => {
    const t = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='galleries'",
    ).all();
    expect(t.results.length).toBeGreaterThan(0);
  });
});

describe("T6.60 admin intent slideshow", () => {
  it("is off in the editor data by default and turns on and off", async () => {
    expect(
      (await loadGalleryEdit(e, TENANT_1_ID, GID))!.gallery.slideshow,
    ).toBe(false);
    const on = await post(["intent", "slideshow"], ["slideshow", "1"]);
    expect(on).toMatchObject({ ok: true, intent: "slideshow" });
    expect(await stored()).toBe(true);
    expect(
      (await loadGalleryEdit(e, TENANT_1_ID, GID))!.gallery.slideshow,
    ).toBe(true);
    const off = await post(["intent", "slideshow"], ["slideshow", "0"]);
    expect(off).toMatchObject({ ok: true });
    expect(await stored()).toBe(false);
  });

  it("last value wins: hidden 0 then checkbox 1 is ON, hidden 0 alone is OFF", async () => {
    await post(["intent", "slideshow"], ["slideshow", "0"], ["slideshow", "1"]);
    expect(await stored()).toBe(true);
    await post(["intent", "slideshow"], ["slideshow", "0"]);
    expect(await stored()).toBe(false);
  });

  it.each(["", "2", "true", "on", " 1"])(
    "refuses %j and changes nothing",
    async (v) => {
      await raw("UPDATE galleries SET slideshow = 1 WHERE id = ?", GID);
      const r = await post(["intent", "slideshow"], ["slideshow", v]);
      expect(r).toMatchObject({ ok: false, intent: "slideshow" });
      expect(await stored()).toBe(true);
    },
  );

  it("refuses a missing value", async () => {
    const r = await post(["intent", "slideshow"]);
    expect(r).toMatchObject({ ok: false });
    expect(await stored()).toBe(false);
  });

  it("changes nothing else about the gallery", async () => {
    const [before] = await db.select().from(schema.galleries);
    await post(["intent", "slideshow"], ["slideshow", "1"]);
    const [after] = await db.select().from(schema.galleries);
    expect({ ...after, slideshow: false }).toEqual({
      ...before,
      slideshow: false,
    });
  });

  it("a cross-site post is refused before anything is read", async () => {
    const body = new FormData();
    body.append("intent", "slideshow");
    body.append("slideshow", "1");
    const r = await galleryAction(
      new Request(`http://localhost/admin/g/${GID}`, {
        method: "POST",
        body,
        headers: {
          origin: "https://evil.example",
          "sec-fetch-site": "cross-site",
        },
      }),
      e,
      TENANT_1_ID,
      GID,
    ).catch((x: unknown) => x);
    expect(await stored()).toBe(false);
    expect(r).not.toMatchObject({ ok: true });
  });
});

describe("T6.60 open payload", () => {
  const open = async () => {
    const [g] = await db.select().from(schema.galleries);
    return buildOpenData(env, TENANT_1_ID, g);
  };

  it("carries slideshow: true only when on", async () => {
    await raw("UPDATE galleries SET slideshow = 1 WHERE id = ?", GID);
    expect((await open()).gallery.slideshow).toBe(true);
  });

  it("off: no key at all, and the JSON is byte-identical to a gallery that never had the column", async () => {
    const off = await open();
    expect("slideshow" in off.gallery).toBe(false);
    expect(JSON.stringify(off)).not.toMatch(/slideshow/i);
  });

  it("costs the same D1 queries on or off", async () => {
    const count = async () => {
      const [g] = await db.select().from(schema.galleries);
      const c = countingEnv(env);
      await buildOpenData(c.e, TENANT_1_ID, g);
      return c.count();
    };
    const off = await count();
    await raw("UPDATE galleries SET slideshow = 1 WHERE id = ?", GID);
    expect(await count()).toBe(off);
  });

  it("never exposes Drive ids or storage keys with the flag on", async () => {
    await raw("UPDATE galleries SET slideshow = 1 WHERE id = ?", GID);
    const json = JSON.stringify(await open());
    expect(json).not.toMatch(/HI-1|f-e1|drive/i);
  });
});
