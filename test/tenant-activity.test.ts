import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getDb } from "../app/db";
import { TENANT_1_ID as T1 } from "../app/lib/constants";
import { activityQuery } from "../app/lib/server/activity";
import {
  activityCsv,
  favoritesTxt,
  loadActivity,
  loadFavoritesAdmin,
} from "../app/lib/server/admin-activity";
import { loadGallery, photoMap } from "../app/lib/server/admin-activity/shared";
import { activityData } from "../app/routes/admin.g.$id.activity";
import { csvResponse } from "../app/routes/admin.g.$id.activity-csv";
import { favoritesData } from "../app/routes/admin.g.$id.favorites";
import { txtResponse } from "../app/routes/admin.g.$id.favorites-txt";
import activityRoute from "../app/routes/admin.g.$id.activity.tsx?raw";
import csvRoute from "../app/routes/admin.g.$id.activity-csv.tsx?raw";
import favRoute from "../app/routes/admin.g.$id.favorites.tsx?raw";
import txtRoute from "../app/routes/admin.g.$id.favorites-txt.tsx?raw";
import { migrateDb, resetTables } from "./support/d1";
import { recordingEnv } from "./support/recording-db";

/**
 * T7.2k: the admin activity page, CSV and favorites read only rows of the
 * Host's tenant. Two tenants with the SAME slug, photo names, visitor emails,
 * favorites, downloads and views on both sides; plus "trap" rows that name the
 * OTHER side's gallery but carry the wrong tenant_id (the stats tables have no
 * FK to galleries), which must never show up.
 */
const T2 = "00000000-0000-4000-8000-000000000002";
const SIDES = [
  { n: "a", tenant: T1, other: T2 },
  { n: "b", tenant: T2, other: T1 },
] as const;
type Side = (typeof SIDES)[number];
const A = SIDES[0];
const B = SIDES[1];
const gal = (s: Side) => `g-${s.n}`;
const pid = (s: Side, i: number) => `p-${s.n}-${i}`;
const vid = (s: Side, k: string) => `v-${s.n}-${k}`;
const e = { ...env, ALLOW_DEV_ADMIN: "1" } as Env;
const run = (sql: string, ...b: unknown[]) =>
  env.DB.prepare(sql)
    .bind(...b)
    .run();
const iso = (n: number) =>
  new Date(Date.UTC(2026, 0, 1, 12, 0, 0) + n * 1000)
    .toISOString()
    .replace(/\.\d{3}Z$/, "Z");
const req = (path: string) =>
  new Request(`http://localhost:5173/admin/g/x/${path}`);
const text = async (r: Response | null) => (r ? r.text() : null);
const status = async (p: Promise<unknown>) => {
  try {
    await p;
    return 200;
  } catch (x) {
    return (x as Response).status;
  }
};

async function seedSide(
  s: Side,
  galleryId: string,
  tenant: string,
  tag: string,
) {
  const t = `${tag}`;
  const photo = (i: number) => `${pid(s, i)}${t}`;
  await run(
    "INSERT OR IGNORE INTO tenants (id, subdomain, name, timezone, locale) VALUES (?1, 'dos', 'Dos', 'UTC', 'es')",
    T2,
  );
  const vs = ["ana", "bob", "anon"].map((k) => vid(s, k));
  if (!t) {
    await run(
      "INSERT INTO galleries (tenant_id, id, drive_folder_id, slug, title, status) VALUES (?1, ?2, ?3, 'boda', 'Boda', 'published')",
      tenant,
      galleryId,
      `folder-${s.n}`,
    );
    for (let i = 1; i <= 3; i++)
      await run(
        "INSERT INTO photos (tenant_id, id, gallery_id, base_name, set_name, sort, drive_highres_id) VALUES (?1, ?2, ?3, ?4, ?6, ?5, 'hr')",
        tenant,
        photo(i),
        galleryId,
        `IMG_${i}`,
        i,
        `Set${t}`,
      );
    for (const [i, v] of vs.entries())
      await run(
        "INSERT INTO visitors (tenant_id, id, gallery_id, email) VALUES (?1, ?2, ?3, ?4)",
        tenant,
        v,
        galleryId,
        [`ana@example.com`, `bob@example.com`, `anon-1@anon.invalid`][i],
      );
  }
  await run(
    "INSERT INTO gallery_views (tenant_id, gallery_id, visitor_id, country, device, browser, referrer_host, created_at) VALUES (?1, ?2, ?3, ?4, 'mobile', 'Chrome', 'x.com', ?5)",
    tenant,
    galleryId,
    vs[0],
    t ? "ZZ" : "AR",
    iso(5),
  );
  await run(
    "INSERT INTO downloads (tenant_id, id, gallery_id, photo_id, visitor_id, variant, kind, bulk_id, bulk_scope, created_at) VALUES (?1, ?2, ?3, NULL, ?4, 'web', 'bulk', NULL, 'all', ?5)",
    tenant,
    `hdr-${s.n}${t}`,
    galleryId,
    vs[0],
    iso(10),
  );
  for (let i = 0; i < 4; i++)
    await run(
      "INSERT INTO downloads (tenant_id, id, gallery_id, photo_id, visitor_id, variant, kind, bulk_id, created_at) VALUES (?1, ?2, ?3, ?4, ?5, 'web', ?6, ?7, ?8)",
      tenant,
      `d-${s.n}${t}-${i}`,
      galleryId,
      photo((i % 3) + 1),
      vs[i % 2],
      i < 2 ? "bulk" : "single",
      i < 2 ? `hdr-${s.n}${t}` : null,
      iso(20 + i),
    );
  if (!t) {
    for (const [i, v] of vs.slice(0, 2).entries())
      await run(
        "INSERT INTO favorites (tenant_id, gallery_id, visitor_id, photo_id, list_name, created_at) VALUES (?1, ?2, ?3, ?4, 'Favoritas', ?5)",
        tenant,
        galleryId,
        v,
        photo(i + 1),
        iso(30 + i),
      );
    await run(
      "INSERT INTO photo_approvals (tenant_id, gallery_id, photo_id, visitor_id, version) VALUES (?1, ?2, ?3, ?4, 1)",
      tenant,
      galleryId,
      photo(1),
      vs[0],
    ).catch(() => undefined);
  }
}

beforeAll(async () => {
  await migrateDb();
  // T7.2z drops this temporary key-only index.
});
beforeEach(async () => {
  await resetTables(
    "photo_approvals",
    "favorites",
    "downloads",
    "gallery_views",
    "visitors",
    "photos",
    "galleries",
  );
  for (const s of SIDES) await seedSide(s, gal(s), s.tenant, "");
  // Traps: rows of the OTHER tenant that name this side's gallery id.
  for (const s of SIDES) await seedSide(s, gal(s), s.other, "-trap");
});

const fn = {
  page: (x: Env, t: string, id: string) =>
    loadActivity(x, t, id, new URLSearchParams()),
  csv: (x: Env, t: string, id: string) => activityCsv(x, t, id),
  fav: (x: Env, t: string, id: string) => loadFavoritesAdmin(x, t, id),
  txt: (x: Env, t: string, id: string) => favoritesTxt(x, t, id, null),
};

describe("T7.2k admin activity per tenant", () => {
  for (const s of SIDES) {
    it(`side ${s.n}: page, CSV, favorites and txt hold only its own rows`, async () => {
      const page = await loadActivity(
        e,
        s.tenant,
        gal(s),
        new URLSearchParams(),
      );
      const json = JSON.stringify(page);
      expect(page!.gallery.slug).toBe("boda");
      expect(page!.summary).toEqual({
        views: 1,
        visitors: 2,
        photos: 4,
        bulks: 1,
      });
      expect(page!.visitorOptions).toEqual([
        "ana@example.com",
        "bob@example.com",
      ]);
      expect(page!.breakdown.countries).toEqual([{ value: "AR", count: 1 }]);
      expect(page!.rows.map((r) => r.id).sort()).toEqual(
        [`d-${s.n}-2`, `d-${s.n}-3`, `hdr-${s.n}`].sort(),
      );
      expect(json).not.toContain("-trap");
      expect(json).not.toContain("ZZ");

      const csv = (await text(await activityCsv(e, s.tenant, gal(s))))!;
      expect(csv.trim().split("\n")).toHaveLength(1 + 5);
      expect(csv).not.toContain("trap");
      expect(csv).toContain(`hdr-${s.n}`);

      const fav = await loadFavoritesAdmin(e, s.tenant, gal(s));
      expect(JSON.stringify(fav)).not.toContain("trap");
      expect(fav!.visitors.map((v) => v.label)).toEqual([
        "ana@example.com",
        "bob@example.com",
      ]);
      expect(fav!.all).toHaveLength(2);

      const txt = (await text(await favoritesTxt(e, s.tenant, gal(s), null)))!;
      expect(txt.trim().split("\n").sort()).toEqual(["IMG_1", "IMG_2"]);
      expect(
        await text(await favoritesTxt(e, s.tenant, gal(s), "ana@example.com")),
      ).toContain("IMG_1");
      expect(
        await favoritesTxt(e, s.tenant, gal(s), "ana-trap@example.com"),
      ).toBeNull();
    });

    it(`side ${s.n}: loadGallery, photoMap and activityQuery are scoped`, async () => {
      expect((await loadGallery(e, s.tenant, gal(s)))?.slug).toBe("boda");
      expect(await loadGallery(e, s.other, gal(s))).toBeNull();
      expect([...(await photoMap(e, s.tenant, gal(s))).keys()].sort()).toEqual(
        [1, 2, 3].map((i) => pid(s, i)),
      );
      expect((await photoMap(e, s.other, gal(s))).size).toBe(0);
      const mine = await activityQuery(getDb(e), s.tenant, gal(s));
      expect(mine.map((r) => r.id).filter((i) => i.includes("trap"))).toEqual(
        [],
      );
      expect(mine).toHaveLength(5);
      // The trap rows are those of tenant `other` in this gallery id.
      expect(await activityQuery(getDb(e), s.other, gal(s))).toHaveLength(5);
    });

    it(`side ${s.n}: a gallery id of the other tenant is a uniform 404 after ONE read`, async () => {
      const foreign = gal(s.n === "a" ? B : A);
      for (const [name, f] of Object.entries(fn)) {
        const rec = recordingEnv({ ...e } as Env);
        expect(await f(rec.e, s.tenant, foreign), name).toBeNull();
        expect(rec.seen.length, name).toBe(1);
        expect(rec.seen[0].sql).toMatch(/"galleries"/);
        expect(rec.seen[0].binds).toContain(s.tenant);
        const rec2 = recordingEnv({ ...e } as Env);
        expect(await f(rec2.e, s.tenant, "nope"), name).toBeNull();
        expect(rec2.seen.length, name).toBe(1);
      }
      expect(
        await status(activityData(req("activity"), e, foreign, s.tenant)),
      ).toBe(404);
      expect(
        await status(csvResponse(req("activity.csv"), e, foreign, s.tenant)),
      ).toBe(404);
      expect(
        await status(favoritesData(req("favorites"), e, foreign, s.tenant)),
      ).toBe(404);
      expect(
        await status(txtResponse(req("favorites.txt"), e, foreign, s.tenant)),
      ).toBe(404);
    });
  }

  it("route helpers answer for the own tenant and require the admin", async () => {
    expect(
      (await activityData(req("activity"), e, gal(B), T2)).gallery.id,
    ).toBe(gal(B));
    expect((await csvResponse(req("activity.csv"), e, gal(A), T1)).status).toBe(
      200,
    );
    expect(
      (await favoritesData(req("favorites"), e, gal(A), T1)).gallery.id,
    ).toBe(gal(A));
    expect(
      (await txtResponse(req("favorites.txt"), e, gal(B), T2)).status,
    ).toBe(200);
    const nonAdmin = { ...e, ALLOW_DEV_ADMIN: "0" } as Env;
    expect(
      await status(activityData(req("activity"), nonAdmin, gal(A), T1)),
    ).toBe(401);
  });

  it("every route passes the request's tenant", () => {
    for (const src of [activityRoute, favRoute, txtRoute])
      expect(src).toContain("context.get(tenantContext).id");
    // The CSV also needs the tenant's zone (T7.7): it takes the whole tenant.
    expect(csvRoute).toContain("context.get(tenantContext)");
  });

  it("a blank tenant throws before any query", async () => {
    for (const bad of ["", "  "]) {
      for (const [name, f] of Object.entries(fn)) {
        const rec = recordingEnv({ ...e } as Env);
        await expect(f(rec.e, bad, gal(A)), name).rejects.toThrow();
        expect(rec.seen, name).toEqual([]);
      }
      const rec = recordingEnv({ ...e } as Env);
      await expect(loadGallery(rec.e, bad, gal(A))).rejects.toThrow();
      await expect(photoMap(rec.e, bad, gal(A))).rejects.toThrow();
      expect(() => activityQuery(getDb(rec.e), bad, gal(A))).toThrow();
      expect(rec.seen).toEqual([]);
    }
  });

  it("every statement names the tenant, binds it, has no table scan and <= 100 params", async () => {
    // 60 bulk headers so the children `IN (...)` is at its widest (a page is 50).
    for (let i = 0; i < 60; i++)
      await run(
        "INSERT INTO downloads (tenant_id, id, gallery_id, photo_id, visitor_id, variant, kind, created_at) VALUES (?1, ?2, ?3, NULL, ?4, 'web', 'bulk', ?5)",
        T1,
        `bh-${i}`,
        gal(A),
        vid(A, "ana"),
        iso(100 + i),
      );
    const rec = recordingEnv({ ...e } as Env);
    await loadActivity(rec.e, T1, gal(A), new URLSearchParams());
    await loadActivity(
      rec.e,
      T1,
      gal(A),
      new URLSearchParams("visitor=ana@example.com&size=web"),
    );
    await loadActivity(rec.e, T1, gal(A), new URLSearchParams("visitor=anon"));
    await text(await activityCsv(rec.e, T1, gal(A)));
    await loadFavoritesAdmin(rec.e, T1, gal(A));
    await favoritesTxt(rec.e, T1, gal(A), vid(A, "ana"));
    expect(rec.seen.length).toBeGreaterThan(15);
    for (const s of rec.seen) {
      expect(s.sql, s.sql).toMatch(/tenant_id/);
      expect(s.binds, s.sql).toContain(T1);
      expect(s.binds.length, s.sql).toBeLessThanOrEqual(100);
      // every table reference is covered by a tenant predicate
      const refs = (s.sql.match(/\b(from|join)\s+"?\w+"?/gi) ?? []).length;
      const preds = (s.sql.match(/tenant_id/g) ?? []).length;
      expect(preds, s.sql).toBeGreaterThanOrEqual(refs);
      const plan = (
        await env.DB.prepare(`EXPLAIN QUERY PLAN ${s.sql}`)
          .bind(...s.binds)
          .all()
      ).results as { detail: string }[];
      for (const p of plan)
        expect(p.detail, s.sql).not.toMatch(/^SCAN (?!CONSTANT ROW)/);
    }
    expect(Math.max(...rec.seen.map((s) => s.binds.length))).toBeGreaterThan(
      50,
    );
  });
});
