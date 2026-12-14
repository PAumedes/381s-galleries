import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { TENANT_1_ID as T1 } from "../app/lib/constants";
import {
  activityCsv,
  favoritesTxt,
  loadActivity,
  loadFavoritesAdmin,
} from "../app/lib/server/admin-activity";
import { migrateDb, resetTables } from "./support/d1";
import { recordingEnv } from "./support/recording-db";

/**
 * T7.2k characterization (recorded BEFORE the conversion, tenant #1 alone):
 * every statement, bound parameter and output of the admin activity page, the
 * CSV export (more than one keyset page) and the favorites page / `.txt`.
 * The conversion may change only the added tenant predicate and bound tenant.
 */
const G = "aaaaaaaa-0000-4000-8000-00000000000a";
const run = (sql: string, ...b: unknown[]) =>
  env.DB.prepare(sql)
    .bind(...b)
    .run();
const norm = (v: unknown): unknown => {
  if (v === T1) return "<tenant1>";
  return v;
};
const iso = (n: number) =>
  new Date(Date.UTC(2026, 0, 1, 12, 0, 0) + n * 1000)
    .toISOString()
    .replace(/\.\d{3}Z$/, "Z");

beforeAll(migrateDb);
beforeEach(async () => {
  await resetTables(
    "favorites",
    "downloads",
    "gallery_views",
    "visitors",
    "photos",
    "galleries",
  );
  await run(
    "INSERT INTO galleries (tenant_id, id, drive_folder_id, slug, title, status) VALUES ('00000000-0000-4000-8000-000000000001', ?1, 'folder-a', 'boda', 'Boda', 'published')",
    G,
  );
  for (const [i, p] of ["p1", "p2", "p3"].entries())
    await run(
      "INSERT INTO photos (tenant_id, id, gallery_id, base_name, set_name, sort, drive_highres_id, missing_since) VALUES ('00000000-0000-4000-8000-000000000001', ?1, ?2, 'IMG_' || ?1, ?3, ?4, 'hr', ?5)",
      p,
      G,
      i < 2 ? "Highlights" : "Fiesta",
      i,
      i === 2 ? iso(0) : null,
    );
  await run(
    "INSERT INTO visitors (tenant_id, id, gallery_id, email) VALUES ('00000000-0000-4000-8000-000000000001', 'v1', ?1, 'Ana@Example.com'), ('00000000-0000-4000-8000-000000000001', 'v2', ?1, 'bob@example.com'), ('00000000-0000-4000-8000-000000000001', 'va', ?1, 'anon-1@anon.invalid')",
    G,
  );
  await run(
    "INSERT INTO gallery_views (tenant_id, gallery_id, visitor_id, country, device, browser, referrer_host, created_at) VALUES ('00000000-0000-4000-8000-000000000001', ?1, 'v1', 'AR', 'mobile', 'Chrome', 'x.com', ?2), ('00000000-0000-4000-8000-000000000001', ?1, 'v2', 'AR', 'desktop', 'Firefox', NULL, ?3), ('00000000-0000-4000-8000-000000000001', ?1, 'va', 'BR', 'mobile', 'Chrome', NULL, ?4)",
    G,
    iso(1),
    iso(2),
    iso(3),
  );
  // 203 per-photo rows + one bulk header with 2 children: the CSV needs 2 pages.
  await run(
    "INSERT INTO downloads (tenant_id, id, gallery_id, photo_id, visitor_id, variant, kind, bulk_id, bulk_scope, created_at) VALUES ('00000000-0000-4000-8000-000000000001', 'hdr', ?1, NULL, 'v1', 'web', 'bulk', NULL, 'all', ?2)",
    G,
    iso(10),
  );
  for (let i = 0; i < 203; i++)
    await run(
      "INSERT INTO downloads (tenant_id, id, gallery_id, photo_id, visitor_id, variant, kind, bulk_id, created_at) VALUES ('00000000-0000-4000-8000-000000000001', ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
      `d${String(i).padStart(3, "0")}`,
      G,
      ["p1", "p2", "p3"][i % 3],
      ["v1", "v2", "va"][i % 3],
      ["web", "highres", "ig"][i % 3],
      i < 2 ? "bulk" : "single",
      i < 2 ? "hdr" : null,
      iso(20 + i),
    );
  await run(
    "INSERT INTO favorites (tenant_id, gallery_id, visitor_id, photo_id, list_name, created_at) VALUES ('00000000-0000-4000-8000-000000000001', ?1, 'v1', 'p1', 'Favoritas', ?2), ('00000000-0000-4000-8000-000000000001', ?1, 'v1', 'p3', 'Favoritas', ?3), ('00000000-0000-4000-8000-000000000001', ?1, 'v2', 'p1', 'Otra', ?4), ('00000000-0000-4000-8000-000000000001', ?1, 'va', 'p2', 'Favoritas', ?5)",
    G,
    iso(1),
    iso(2),
    iso(3),
    iso(4),
  );
});

async function readAll(res: Response | null) {
  return res ? await res.text() : null;
}

describe("T7.2k admin activity of tenant #1 (golden)", () => {
  it("page, filters, CSV, favorites page and txt", async () => {
    const { e, seen } = recordingEnv({ ...env } as Env);
    const out: unknown = {
      none: await loadActivity(e, T1, "nope", new URLSearchParams()),
      page: await loadActivity(e, T1, G, new URLSearchParams()),
      filtered: await loadActivity(
        e,
        T1,
        G,
        new URLSearchParams("visitor=ana@example.com&size=web"),
      ),
      anon: await loadActivity(e, T1, G, new URLSearchParams("visitor=anon")),
      cursor: await loadActivity(
        e,
        T1,
        G,
        new URLSearchParams(`cursor=${iso(100)}|d050`),
      ),
      csvNone: await readAll(await activityCsv(e, T1, "nope")),
      csv: await readAll(await activityCsv(e, T1, G)),
      favNone: await loadFavoritesAdmin(e, T1, "nope"),
      fav: await loadFavoritesAdmin(e, T1, G),
      txtNone: await readAll(await favoritesTxt(e, T1, "nope", null)),
      txtAll: await readAll(await favoritesTxt(e, T1, G, null)),
      txtV1: await readAll(await favoritesTxt(e, T1, G, "ana@example.com")),
      txtMissing: await readAll(await favoritesTxt(e, T1, G, "ghost")),
    };
    const doc = {
      out,
      sql: seen.map((s) => ({ sql: s.sql, binds: s.binds.map(norm) })),
    };
    await expect(JSON.stringify(doc, null, 2)).toMatchFileSnapshot(
      "./golden/activity-tenant1.txt",
    );
    expect(seen.length).toBeGreaterThan(20);
  });
});
