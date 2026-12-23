import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { TENANT_1_ID } from "../app/lib/server/tenant";
import { testMigrations } from "./support/d1";

/**
 * T7.2z: migration 0031 rebuilds every tenant table WITHOUT the temporary
 * `tenant_id DEFAULT '<tenant #1>'`, drops the four temporary key indexes and
 * keeps every row, FK, index and trigger. The database is first migrated to
 * 0030 (production today), seeded as tenant #1 would be, then 0031 is applied.
 */
const all = testMigrations();
const idx = all.findIndex((m) => m.name.startsWith("0031_"));
// While 0031 does not exist (red step) "before" and "after" are the same state.
const upTo = idx < 0 ? all.length : idx;
const T1 = TENANT_1_ID;
const T2 = "00000000-0000-4000-8000-000000000002";

const run = (s: string, ...b: unknown[]) =>
  env.DB.prepare(s)
    .bind(...b)
    .run();
const rows = async <T = Record<string, unknown>>(s: string, ...b: unknown[]) =>
  (
    await env.DB.prepare(s)
      .bind(...b)
      .all<T>()
  ).results;
const msgOf = (e: unknown) =>
  `${(e as Error).message} ${String((e as Error).cause ?? "")}`;
const rejects = async (s: string, ...b: unknown[]) => {
  let err: unknown = null;
  try {
    await run(s, ...b);
  } catch (e) {
    err = e;
  }
  expect(err, s).not.toBeNull();
  return msgOf(err);
};

const DATA_TABLES = [
  "clients",
  "galleries",
  "delivery_rounds",
  "photos",
  "visitors",
  "photo_versions",
  "favorites",
  "photo_approvals",
  "downloads",
  "gallery_views",
  "rate_limits",
  "settings",
  "ignored_folders",
];
const TEMP_INDEXES = [
  "settings_key_idx",
  "rate_limits_key_idx",
  "galleries_slug_nocase_idx",
  "clients_slug_nocase_idx",
];

const SEED = [
  "INSERT INTO clients (id, slug, name, pin_hash, pin_epoch, logo_type, logo_v, default_mode, default_show_on_home, page_enabled, created_at) VALUES ('c1','ana','Ana','pbkdf2$x',3,'image/png','v7','delivery',1,0,'2025-05-05T05:05:05Z'), ('c2','luis','Luis',NULL,0,NULL,NULL,'proofing',0,1,'2025-06-06T06:06:06Z')",
  "INSERT INTO galleries (id, drive_folder_id, slug, title, client_name, event_date, pin_hash, expires_at, client_id, status, versioning, slideshow, mode, theme, palette, cover_layout, grid_style, grid_gap, show_on_home, allow_highres, allow_web, allow_ig, allow_bulk, require_email, use_watermark_preview, drive_modified_at, last_synced_at, sync_issues_json, folder_missing_since, archived_prev_status, archived_by_sync, created_at) VALUES ('g1','f1','boda','Boda','Ana y Beto','2025-03-01','pbkdf2$y','2030-01-01','c1','published',1,1,'proofing','dark','oscuro','dividida','cuadricula','amplio',1,0,1,0,1,0,1,'2025-03-02T00:00:00Z','2025-03-03T00:00:00Z','[\"x\"]',NULL,NULL,0,'2025-02-01T00:00:00Z'), ('g2','f2','xv','XV',NULL,NULL,NULL,NULL,NULL,'draft',0,0,'delivery','light','claro','completa','filas','normal',0,1,1,1,1,1,0,NULL,NULL,NULL,'2025-04-04T00:00:00Z','published',1,'2025-02-02T00:00:00Z'), ('g3','f3','extra','Extra',NULL,NULL,NULL,NULL,'c2','archived',0,0,'delivery','light','arena','minima','columnas','compacto',0,1,1,1,1,1,0,NULL,NULL,NULL,NULL,NULL,0,'2025-02-03T00:00:00Z')",
  "INSERT INTO delivery_rounds (id, gallery_id, number, folder_round, name, started_at) VALUES ('r1','g1',1,NULL,'primera','2025-03-05T00:00:00Z'), ('r2','g1',2,2,NULL,'2025-03-06T00:00:00Z')",
  "INSERT INTO photos (id, gallery_id, set_name, base_name, drive_highres_id, drive_web_id, drive_ig_id, drive_thumb_id, drive_wm_id, drive_thumb_wm_id, drive_tiff_id, highres_bytes, width, height, taken_at, sort, missing_since, variant_versions, cache_warm_key, cache_expected_key, cache_warm_fail_count, cache_warm_retry_at) VALUES ('p1','g1','Highlights','A','hr1','w1','i1','t1','m1','tm1','tf1',123456,6000,4000,'2025-03-01T10:00:00Z',1,NULL,'{\"web\":\"a\"}','kw1','ke1',2,'2025-03-07T00:00:00Z'), ('p2','g1','Highlights','B','hr2',NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,2,'2025-03-08T00:00:00Z',NULL,NULL,NULL,0,NULL), ('p3','g2','Highlights','A','hr3',NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,1,NULL,NULL,NULL,NULL,0,NULL)",
  "INSERT INTO photos (id, gallery_id, set_name, base_name, drive_highres_id, sort) WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 150) SELECT 'bp' || i, 'g3', 'Bulk', 'B' || i, 'bh' || i, i FROM n",
  "UPDATE galleries SET cover_photo_id = 'p1', cover_photo_id_mobile = 'p2', cover_focus_x = 10.5, cover_focus_y = 20.25, cover_focus_mobile_x = 1, cover_focus_mobile_y = 99.5 WHERE id = 'g1'",
  "INSERT INTO visitors (id, gallery_id, email, name, first_seen) VALUES ('v1','g1','a@x.co','A','2025-03-10T00:00:00Z'), ('v2','g1','b@x.co',NULL,'2025-03-11T00:00:00Z'), ('v3','g2','a@x.co',NULL,'2025-03-12T00:00:00Z')",
  "INSERT INTO photo_versions (photo_id, gallery_id, version, round_id, drive_highres_id, drive_web_id, drive_ig_id, drive_thumb_id, drive_wm_id, drive_thumb_wm_id, drive_tiff_id, highres_bytes, drive_versions, width, height, first_seen_at) VALUES ('p1','g1',1,NULL,'hr1','w1','i1','t1','m1','tm1','tf1',1,'{\"a\":1}',10,20,'2025-03-13T00:00:00Z'), ('p1','g1',2,'r2','hr1b',NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,'2025-03-14T00:00:00Z'), ('p2','g1',1,'r1','hr2',NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,'2025-03-15T00:00:00Z')",
  "INSERT INTO favorites (gallery_id, visitor_id, photo_id, list_name, comment, created_at) VALUES ('g1','v1','p1','Favoritos','linda','2025-03-16T00:00:00Z'), ('g1','v1','p2','Otra',NULL,'2025-03-17T00:00:00Z'), ('g1','v2','p1','Favoritos',NULL,'2025-03-18T00:00:00Z')",
  "INSERT INTO photo_approvals (gallery_id, photo_id, version, visitor_id, approved_at) VALUES ('g1','p1',2,'v1','2025-03-19T00:00:00Z'), ('g1','p2',1,'v2','2025-03-20T00:00:00Z')",
  "INSERT INTO downloads (id, gallery_id, photo_id, visitor_id, variant, kind, token_id, bulk_id, bulk_scope, country, ua, created_at, ip_hash, region, city, continent, timezone, asn, as_org, lang, referrer_host, browser, browser_version, os, device) VALUES ('d1','g1','p1','v1','web','single','tok1',NULL,NULL,'AR','UA/1','2025-03-21T00:00:00Z','ih','BA','CABA','SA','America/Argentina/Buenos_Aires',7303,'Telecom','es-AR','example.com','Chrome','126','Android','mobile'), ('d2','g1',NULL,NULL,'highres','bulk','tok2','b1','all',NULL,NULL,'2025-03-22T00:00:00Z',NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL)",
  "INSERT INTO gallery_views (gallery_id, visitor_id, country, ip_hash, created_at, region, city, continent, timezone, asn, as_org, lang, referrer_host, browser, browser_version, os, device) VALUES ('g1','v1','AR','h1','2025-03-23T00:00:00Z','BA','CABA','SA','America/Argentina/Buenos_Aires',7303,'Telecom','es-AR','example.com','Chrome','126','Android','desktop'), ('g2',NULL,'US','h2','2025-03-24T00:00:00Z',NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL)",
  "INSERT INTO rate_limits (key, count, window_start) VALUES ('pin:h1:g1', 2, '2026-01-01T00:00:00Z'), ('dlj:tok1', 1, '2026-01-01T00:00:00Z'), ('pin:1.2.3.4:unknown', 5, '2026-01-01T00:00:01Z')",
  "INSERT INTO settings (key, value) VALUES ('studio_name','Mi estudio'), ('drive_root_id','root1'), ('google_refresh_token','sealed'), ('warm_cursor:g1','done:abc')",
  "INSERT INTO ignored_folders (drive_folder_id, deleted_at) VALUES ('gone1','2026-01-02T00:00:00Z'), ('gone2','2026-01-03T00:00:00Z')",
];

const norm = (r: Record<string, unknown>) =>
  JSON.stringify(Object.fromEntries(Object.entries(r).sort()));
const dumpTable = async (t: string) =>
  (await rows(`SELECT * FROM ${t}`)).map(norm).sort();
const columnsOf = async (t: string) =>
  (await rows<Record<string, unknown>>(`PRAGMA table_info(${t})`)).map((c) => ({
    ...c,
    dflt_value: c.name === "tenant_id" ? null : c.dflt_value,
  }));
const fksOf = async (t: string) =>
  (await rows<Record<string, unknown>>(`PRAGMA foreign_key_list(${t})`)).map(
    norm,
  );
const sqlOf = async (type: string) =>
  Object.fromEntries(
    (
      await rows<{ name: string; sql: string | null }>(
        `SELECT name, sql FROM sqlite_master WHERE type = ?1 AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'`,
        type,
      )
    ).map((r) => [r.name, r.sql]),
  );

const before: Record<string, string[]> = {};
const columnsBefore: Record<string, unknown[]> = {};
const fksBefore: Record<string, string[]> = {};
let triggersBefore: Record<string, string | null> = {};
let indexesBefore: Record<string, string | null> = {};
let tablesBefore: Record<string, string | null> = {};
const counts: string[] = [];

beforeAll(async () => {
  await applyD1Migrations(env.DB, all.slice(0, upTo));
  for (const s of SEED) await run(s);
  for (const t of DATA_TABLES) {
    before[t] = await dumpTable(t);
    columnsBefore[t] = await columnsOf(t);
    fksBefore[t] = await fksOf(t);
  }
  triggersBefore = await sqlOf("trigger");
  indexesBefore = await sqlOf("index");
  tablesBefore = await sqlOf("table");
  // Only up to 0031: later migrations are not this file's subject.
  await applyD1Migrations(env.DB, idx < 0 ? all : all.slice(0, idx + 1));
  await run(
    "INSERT INTO tenants (id, subdomain, name, timezone, locale) VALUES (?1, 'dos', 'Dos', 'UTC', 'es')",
    T2,
  );
});

describe("migration 0031_tenant_enforce (T7.2z)", () => {
  it("is named 0031_tenant_enforce.sql, right after 0030", () => {
    expect(all[idx]?.name).toBe("0031_tenant_enforce.sql");
    expect(all[idx - 1]?.name).toBe("0030_client_tenant_move.sql");
  });

  it("keeps every row of every table, ALL columns identical (tenant_id included)", async () => {
    for (const t of DATA_TABLES) {
      expect(before[t]!.length, `${t} was seeded`).toBeGreaterThan(0);
      const after = await dumpTable(t);
      expect(after.length, `${t} row count`).toBe(before[t]!.length);
      expect(after, t).toEqual(before[t]);
      expect(
        await rows(`SELECT 1 FROM ${t} WHERE tenant_id IS NOT ?1`, T1),
        `${t} rows not of tenant #1`,
      ).toEqual([]);
      counts.push(`${t}=${after.length}`);
    }
    console.log(`T7.2z rows kept: ${counts.join(" ")}`);
    const photos = await rows<{ n: number }>(
      "SELECT count(*) AS n FROM photos",
    );
    expect(photos[0]!.n).toBe(153);
  });

  it("keeps the column list, order, types, NOT NULL and primary keys of every table (tenant_id only loses its DEFAULT)", async () => {
    for (const t of DATA_TABLES)
      expect(await columnsOf(t), t).toEqual(columnsBefore[t]);
  });

  it("keeps every foreign key (composite ones, ON DELETE actions) as it was", async () => {
    for (const t of DATA_TABLES)
      expect(await fksOf(t), t).toEqual(fksBefore[t]);
  });

  it("the table definitions are the old ones except the DEFAULT of tenant_id", async () => {
    const after = await sqlOf("table");
    for (const t of DATA_TABLES)
      expect(after[t], t).toBe(
        tablesBefore[t]!.replace(` DEFAULT '${T1}'`, ""),
      );
  });

  it("leaves no dangling foreign key and no leftover backup table", async () => {
    expect(await rows("PRAGMA foreign_key_check")).toEqual([]);
    const names = (
      await rows<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type='table'",
      )
    ).map((r) => r.name);
    expect(names.filter((n) => /bak|_new|tmp/i.test(n))).toEqual([]);
  });

  it("keeps every trigger EXACTLY (same name, same SQL), including the 0030 tenant-move guard", async () => {
    const after = await sqlOf("trigger");
    expect(Object.keys(triggersBefore).length).toBe(19);
    expect(triggersBefore).toHaveProperty("clients_tenant_move");
    expect(after).toEqual(triggersBefore);
  });

  it("keeps every index exactly except the four temporary key indexes", async () => {
    const after = await sqlOf("index");
    const expected = Object.fromEntries(
      Object.entries(indexesBefore).filter(([n]) => !TEMP_INDEXES.includes(n)),
    );
    for (const n of TEMP_INDEXES) expect(indexesBefore, n).toHaveProperty(n);
    expect(after).toEqual(expected);
    for (const n of TEMP_INDEXES) expect(after, n).not.toHaveProperty(n);
  });

  it("no tenant_id column has a DEFAULT any more; NOT NULL and the FK to tenants stay", async () => {
    for (const t of DATA_TABLES) {
      const col = (
        await rows<{ name: string; notnull: number; dflt_value: unknown }>(
          `PRAGMA table_info(${t})`,
        )
      ).find((c) => c.name === "tenant_id");
      expect(col, t).toMatchObject({ notnull: 1, dflt_value: null });
      expect(
        (
          await rows<{ table: string; from: string; to: string }>(
            `PRAGMA foreign_key_list(${t})`,
          )
        ).some(
          (f) =>
            f.table === "tenants" && f.from === "tenant_id" && f.to === "id",
        ),
        `${t} FK to tenants`,
      ).toBe(true);
    }
  });

  it("an insert that names no tenant fails with NOT NULL in every data table", async () => {
    const inserts: Record<string, string> = {
      clients: "INSERT INTO clients (id, slug, name) VALUES ('nx','nx','N')",
      galleries:
        "INSERT INTO galleries (id, drive_folder_id, slug, title) VALUES ('nx','nxf','nx','T')",
      delivery_rounds:
        "INSERT INTO delivery_rounds (id, gallery_id, number) VALUES ('nx','g1',9)",
      photos:
        "INSERT INTO photos (id, gallery_id, base_name, drive_highres_id) VALUES ('nx','g1','nx','nx')",
      visitors:
        "INSERT INTO visitors (id, gallery_id, email) VALUES ('nx','g1','n@x.co')",
      photo_versions:
        "INSERT INTO photo_versions (photo_id, gallery_id, version, drive_highres_id) VALUES ('p1','g1',9,'x')",
      favorites:
        "INSERT INTO favorites (gallery_id, visitor_id, photo_id, list_name) VALUES ('g1','v1','p3','L')",
      photo_approvals:
        "INSERT INTO photo_approvals (gallery_id, photo_id, version, visitor_id) VALUES ('g1','p1',1,'v2')",
      downloads:
        "INSERT INTO downloads (id, gallery_id, variant, kind) VALUES ('nx','g1','web','single')",
      gallery_views: "INSERT INTO gallery_views (gallery_id) VALUES ('g1')",
      rate_limits:
        "INSERT INTO rate_limits (key, window_start) VALUES ('nx','x')",
      settings: "INSERT INTO settings (key, value) VALUES ('nx','v')",
      ignored_folders:
        "INSERT INTO ignored_folders (drive_folder_id) VALUES ('nx')",
    };
    expect(Object.keys(inserts).sort()).toEqual([...DATA_TABLES].sort());
    for (const [t, sql] of Object.entries(inserts))
      expect(await rejects(sql), t).toMatch(
        new RegExp(`NOT NULL constraint failed: ${t}\\.tenant_id`),
      );
  });

  it("a row for an unknown tenant is still rejected (FK to tenants)", async () => {
    expect(
      await rejects(
        "INSERT INTO settings (tenant_id, key, value) VALUES ('no-such-tenant','k','v')",
      ),
    ).toMatch(/FOREIGN KEY/i);
  });

  it("the old key-only upsert target is gone: ON CONFLICT(key) no longer resolves, the tenant one does", async () => {
    expect(
      await rejects(
        "INSERT INTO settings (tenant_id, key, value) VALUES (?1,'both','1') ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        T1,
      ),
    ).toMatch(/ON CONFLICT clause does not match/i);
    for (const v of ["1", "2"])
      await run(
        "INSERT INTO settings (tenant_id, key, value) VALUES (?1,'both',?2) ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value",
        T1,
        v,
      );
    expect(
      (
        await rows(
          "SELECT value FROM settings WHERE tenant_id = ?1 AND key = 'both'",
          T1,
        )
      )[0],
    ).toEqual({ value: "2" });
    await run("DELETE FROM settings WHERE key = 'both'");
  });
});

describe("T7.2z a SECOND tenant can now write what tenant #1 holds", () => {
  const gal = (id: string, tenant: string, slug: string, folder: string) =>
    run(
      "INSERT INTO galleries (id, tenant_id, slug, title, drive_folder_id) VALUES (?1, ?2, ?3, 'T', ?4)",
      id,
      tenant,
      slug,
      folder,
    );
  const cli = (id: string, tenant: string, slug: string) =>
    run(
      "INSERT INTO clients (id, tenant_id, slug, name) VALUES (?1, ?2, ?3, 'N')",
      id,
      tenant,
      slug,
    );

  it("settings and rate_limits keys already held by tenant #1", async () => {
    for (const key of ["studio_name", "drive_root_id", "google_refresh_token"])
      await run(
        "INSERT INTO settings (tenant_id, key, value) VALUES (?1,?2,'otro')",
        T2,
        key,
      );
    await run(
      "INSERT INTO rate_limits (tenant_id, key, window_start) VALUES (?1,'pin:1.2.3.4:unknown','x')",
      T2,
    );
    expect(
      await rows(
        "SELECT value FROM settings WHERE tenant_id=?1 AND key='studio_name'",
        T1,
      ),
    ).toEqual([{ value: "Mi estudio" }]);
    expect(
      await rows(
        "SELECT count FROM rate_limits WHERE tenant_id=?1 AND key='pin:1.2.3.4:unknown'",
        T1,
      ),
    ).toEqual([{ count: 5 }]);
    // the same key twice in ONE tenant is still rejected
    expect(
      await rejects(
        "INSERT INTO settings (tenant_id, key, value) VALUES (?1,'studio_name','x')",
        T2,
      ),
    ).toMatch(/UNIQUE/i);
    // ignored folder ids are per tenant too
    await run(
      "INSERT INTO ignored_folders (tenant_id, drive_folder_id) VALUES (?1,'gone1')",
      T2,
    );
  });

  it("same-named galleries and clients (slug, case-insensitive, same client name)", async () => {
    await gal("t2-g1", T2, "boda", "t2-f1");
    await cli("t2-c1", T2, "ana");
    await gal("t2-g2", T2, "BODA-2", "t2-f2");
    expect(
      await rejects(
        "INSERT INTO galleries (id, tenant_id, slug, title, drive_folder_id) VALUES ('t2-g3',?1,'Boda','T','t2-f3')",
        T2,
      ),
    ).toMatch(/UNIQUE/i);
    // one tenant: the namespace is shared by galleries and clients
    expect(
      await rejects(
        "INSERT INTO clients (id, tenant_id, slug, name) VALUES ('t2-c2',?1,'boda','N')",
        T2,
      ),
    ).toMatch(/slug_taken/);
    // a Drive folder stays bound once on the whole platform
    expect(
      await rejects(
        "INSERT INTO galleries (id, tenant_id, slug, title, drive_folder_id) VALUES ('t2-g4',?1,'otra','T','f1')",
        T2,
      ),
    ).toMatch(/UNIQUE/i);
  });

  it("tenant #1 data is untouched by all of it", async () => {
    for (const t of DATA_TABLES)
      expect(
        (await rows(`SELECT * FROM ${t} WHERE tenant_id = ?1`, T1))
          .map(norm)
          .sort(),
        t,
      ).toEqual(
        before[t]!.map((r) => r), // before == tenant #1 rows only
      );
  });

  it("every cross-tenant link is still rejected after the rebuild", async () => {
    expect(
      await rejects(
        "INSERT INTO photos (id, tenant_id, gallery_id, base_name, drive_highres_id) VALUES ('x-p',?1,'g1','x','x')",
        T2,
      ),
    ).toMatch(/FOREIGN KEY/i);
    expect(
      await rejects(
        "INSERT INTO galleries (id, tenant_id, slug, title, drive_folder_id, client_id) VALUES ('x-g',?1,'xcl','T','x-f','c1')",
        T2,
      ),
    ).toMatch(/client_tenant_mismatch/);
    expect(
      await rejects("UPDATE clients SET tenant_id = ?1 WHERE id = 'c1'", T2),
    ).toMatch(/client_tenant_in_use/);
  });
});

describe("T7.2z triggers keep working on the rebuilt tables", () => {
  const settingOf = async (tenant: string, key: string) =>
    (
      await rows<{ value: string }>(
        "SELECT value FROM settings WHERE tenant_id = ?1 AND key = ?2",
        tenant,
        key,
      )
    )[0]?.value;

  it("warm_stamp: a photo change bumps the stamp and clears warm_idle of ITS tenant only", async () => {
    await run(
      "INSERT INTO settings (tenant_id, key, value) VALUES (?1,'warm_idle','1'), (?2,'warm_idle','1') ON CONFLICT(tenant_id, key) DO UPDATE SET value = '1'",
      T1,
      T2,
    );
    await run(
      "INSERT INTO settings (tenant_id, key, value) VALUES (?1,'warm_stamp','old') ON CONFLICT(tenant_id, key) DO UPDATE SET value = 'old'",
      T1,
    );
    const t2Stamp = await settingOf(T2, "warm_stamp");
    await run("UPDATE photos SET drive_web_id = 'w-new' WHERE id = 'p2'");
    expect(await settingOf(T1, "warm_stamp")).not.toBe("old");
    expect(await settingOf(T1, "warm_idle")).toBeUndefined();
    expect(await settingOf(T2, "warm_idle")).toBe("1");
    expect(await settingOf(T2, "warm_stamp")).toBe(t2Stamp);
  });

  it("warm_stamp / warm_idle on insert: a photo of tenant 2 writes tenant 2 only", async () => {
    const t1Stamp = await settingOf(T1, "warm_stamp");
    await run(
      "INSERT INTO photos (id, tenant_id, gallery_id, base_name, drive_highres_id) VALUES ('t2-p1',?1,'t2-g1','A','h')",
      T2,
    );
    expect(await settingOf(T2, "warm_stamp")).toMatch(/^[0-9a-f]{16}$/);
    expect(await settingOf(T2, "warm_idle")).toBeUndefined();
    expect(await settingOf(T1, "warm_stamp")).toBe(t1Stamp);
  });

  it("warm_mode: changing a gallery mode resets its photos and stamps its tenant", async () => {
    await run("UPDATE galleries SET mode = 'delivery' WHERE id = 'g1'");
    expect(
      await rows("SELECT cache_expected_key FROM photos WHERE id = 'p1'"),
    ).toEqual([{ cache_expected_key: null }]);
  });

  it("pin_epoch counts PIN changes of that client only", async () => {
    await run("UPDATE clients SET pin_hash = 'new' WHERE id = 'c2'");
    expect(
      await rows(
        "SELECT id, pin_epoch FROM clients WHERE id IN ('c1','c2','t2-c1') ORDER BY id",
      ),
    ).toEqual([
      { id: "c1", pin_epoch: 3 },
      { id: "c2", pin_epoch: 1 },
      { id: "t2-c1", pin_epoch: 0 },
    ]);
  });

  it("deleting a round keeps its versions and nulls round_id", async () => {
    await run("DELETE FROM delivery_rounds WHERE id = 'r1'");
    expect(
      await rows("SELECT round_id FROM photo_versions WHERE photo_id = 'p2'"),
    ).toEqual([{ round_id: null }]);
  });

  it("the cover triggers still demand a photo of the same gallery and clear the cover when it goes", async () => {
    expect(
      await rejects(
        "UPDATE galleries SET cover_photo_id = 'p3' WHERE id = 'g1'",
      ),
    ).toMatch(/cover_photo_id must reference/);
    await run("DELETE FROM photos WHERE id = 'p1'");
    expect(
      await rows("SELECT cover_photo_id FROM galleries WHERE id = 'g1'"),
    ).toEqual([{ cover_photo_id: null }]);
  });

  it("cascades still work: deleting a gallery removes its photos, favorites and approvals", async () => {
    await run("DELETE FROM galleries WHERE id = 'g1'");
    for (const t of [
      "photos",
      "visitors",
      "favorites",
      "photo_approvals",
      "photo_versions",
    ])
      expect(
        await rows(`SELECT 1 FROM ${t} WHERE gallery_id = 'g1'`),
        t,
      ).toEqual([]);
    expect(await rows("PRAGMA foreign_key_check")).toEqual([]);
  });
});

describe("T7.2z query plans stay indexed without the temporary indexes", () => {
  const plan = async (q: string) =>
    (
      await rows<{ detail: string }>(
        `EXPLAIN QUERY PLAN ${q}`,
        ...Array.from(
          {
            length: Math.max(
              0,
              ...[...q.matchAll(/\?(\d)/g)].map((m) => +m[1]!),
            ),
          },
          () => T1,
        ),
      )
    )
      .map((r) => r.detail)
      .join(" | ");

  it("tenant-scoped lookups use the (tenant_id, key) primary keys and the per-tenant slug indexes", async () => {
    for (const q of [
      "SELECT value FROM settings WHERE tenant_id = ?1 AND key = ?2",
      "DELETE FROM settings WHERE tenant_id = ?1 AND key = ?2 AND value = ?3",
      "DELETE FROM rate_limits WHERE tenant_id = ?1 AND key = ?2",
      "UPDATE rate_limits SET count = count - 1 WHERE tenant_id = ?1 AND key = ?2 AND count > 0",
      "SELECT window_start FROM rate_limits WHERE tenant_id = ?1 AND key = ?2",
    ])
      expect(await plan(q), q).toMatch(/SEARCH \w+ USING (COVERING )?INDEX/);
    for (const t of ["galleries", "clients"])
      expect(
        await plan(
          `SELECT 1 FROM ${t} WHERE tenant_id = ?1 AND slug = ?2 COLLATE NOCASE`,
        ),
        t,
      ).toMatch(/USING (COVERING )?INDEX \w+_slug_nocase_unique/);
  });
});
