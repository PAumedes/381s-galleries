import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { TENANT_1_ID } from "../app/lib/server/tenant";
import { testMigrations } from "./support/d1";

// Historical test: the schema as 0029/0030 left it (0031 removes the DEFAULT and
// the temporary key indexes; test/migration-0031.test.ts covers that step).
const all = testMigrations().filter((m) => m.name < "0031_");
const idx = all.findIndex((m) => m.name.startsWith("0029_"));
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

/** Every tenant-owned table (the platform tables are not here). */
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

const SEED = [
  "INSERT INTO clients (id, slug, name, pin_hash) VALUES ('c1','ana','Ana','pbkdf2$x'), ('c2','luis','Luis',NULL)",
  "INSERT INTO galleries (id, drive_folder_id, slug, title, client_id, status, versioning, mode) VALUES ('g1','f1','boda','Boda','c1','published',1,'proofing'), ('g2','f2','xv','XV',NULL,'draft',0,'delivery'), ('g3','f3','extra','Extra','c2','archived',0,'delivery')",
  "INSERT INTO delivery_rounds (id, gallery_id, number, folder_round, name) VALUES ('r1','g1',1,NULL,'primera'), ('r2','g1',2,2,NULL)",
  "INSERT INTO photos (id, gallery_id, set_name, base_name, drive_highres_id, sort) VALUES ('p1','g1','Highlights','A','hr1',1), ('p2','g1','Highlights','B','hr2',2), ('p3','g2','Highlights','A','hr3',1)",
  "UPDATE galleries SET cover_photo_id = 'p1', cover_photo_id_mobile = 'p2', cover_focus_x = 10.5 WHERE id = 'g1'",
  "INSERT INTO visitors (id, gallery_id, email, name) VALUES ('v1','g1','a@x.co','A'), ('v2','g1','b@x.co',NULL), ('v3','g2','a@x.co',NULL)",
  "INSERT INTO photo_versions (photo_id, gallery_id, version, round_id, drive_highres_id) VALUES ('p1','g1',1,NULL,'hr1'), ('p1','g1',2,'r2','hr1b'), ('p2','g1',1,'r1','hr2')",
  "INSERT INTO favorites (gallery_id, visitor_id, photo_id, list_name, comment) VALUES ('g1','v1','p1','Favoritos','linda'), ('g1','v1','p2','Otra',NULL), ('g1','v2','p1','Favoritos',NULL)",
  "INSERT INTO photo_approvals (gallery_id, photo_id, version, visitor_id) VALUES ('g1','p1',2,'v1'), ('g1','p2',1,'v2')",
  "INSERT INTO downloads (id, gallery_id, photo_id, visitor_id, variant, kind, token_id, country) VALUES ('d1','g1','p1','v1','web','single','tok1','AR'), ('d2','g1',NULL,NULL,'highres','bulk','tok2',NULL)",
  "INSERT INTO gallery_views (gallery_id, visitor_id, country, ip_hash) VALUES ('g1','v1','AR','h1'), ('g2',NULL,'US','h2')",
  "INSERT INTO rate_limits (key, count, window_start) VALUES ('pin:h1:g1', 2, '2026-01-01T00:00:00Z'), ('dlj:tok1', 1, '2026-01-01T00:00:00Z')",
  "INSERT INTO settings (key, value) VALUES ('studio_name','Mi estudio'), ('drive_root_id','root1'), ('warm_cursor:g1','done:abc')",
  "INSERT INTO ignored_folders (drive_folder_id, deleted_at) VALUES ('gone1','2026-01-02T00:00:00Z')",
];

const norm = (r: Record<string, unknown>) =>
  JSON.stringify(Object.fromEntries(Object.entries(r).sort()));
const dumpTable = async (t: string, dropTenant: boolean) =>
  (await rows(`SELECT * FROM ${t}`))
    .map((r) => {
      if (dropTenant) delete r.tenant_id;
      return norm(r);
    })
    .sort();

const before: Record<string, string[]> = {};
const triggersBefore: string[] = [];
const indexesBefore: string[] = [];

beforeAll(async () => {
  await applyD1Migrations(env.DB, all.slice(0, idx));
  for (const s of SEED) await run(s);
  for (const t of DATA_TABLES) before[t] = await dumpTable(t, false);
  triggersBefore.push(
    ...(
      await rows<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type='trigger' ORDER BY name",
      )
    ).map((r) => r.name),
  );
  indexesBefore.push(
    ...(
      await rows<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type='index' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
    ).map((r) => r.name),
  );
  await applyD1Migrations(env.DB, all);
  await run(
    "INSERT INTO tenants (id, subdomain, name, timezone, locale) VALUES (?1, 'dos', 'Dos', 'UTC', 'es')",
    T2,
  );
});

describe("migration 0029_tenant_id (T7.2a)", () => {
  it("is named 0029_tenant_id.sql, right after 0028", () => {
    expect(all[idx]?.name).toBe("0029_tenant_id.sql");
    expect(all[idx - 1]?.name).toBe("0028_tenants.sql");
  });

  it("an existing database keeps every row of every table, all columns identical, and every row is tenant #1", async () => {
    for (const t of DATA_TABLES) {
      expect(before[t]!.length, `${t} was seeded`).toBeGreaterThan(0);
      expect(await dumpTable(t, true), t).toEqual(before[t]);
      const bad = await rows(
        `SELECT 1 FROM ${t} WHERE tenant_id IS NOT ?1`,
        T1,
      );
      expect(bad, `${t} rows not of tenant #1`).toEqual([]);
    }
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

  it("keeps every trigger and index by name (plus the new tenant guards and indexes)", async () => {
    const t = (
      await rows<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type='trigger'",
      )
    ).map((r) => r.name);
    expect(t).toEqual(expect.arrayContaining(triggersBefore));
    const i = (
      await rows<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type='index' AND name NOT LIKE 'sqlite_%'",
      )
    ).map((r) => r.name);
    const gone = indexesBefore.filter((n) => !i.includes(n));
    // Only the indexes whose columns changed are replaced (the FK targets).
    expect(gone.sort()).toEqual(
      [
        "delivery_rounds_id_gallery_id_unique",
        "photos_gallery_id_id_unique",
        "visitors_gallery_id_id_unique",
      ].sort(),
    );
  });

  it("every data table has tenant_id NOT NULL, DEFAULT tenant #1 and an FK to tenants(id)", async () => {
    for (const t of DATA_TABLES) {
      const col = (
        await rows<{ name: string; notnull: number; dflt_value: string }>(
          `PRAGMA table_info(${t})`,
        )
      ).find((c) => c.name === "tenant_id");
      expect(col, t).toMatchObject({
        notnull: 1,
        dflt_value: `'${T1}'`,
      });
      const fks = await rows<{ table: string; from: string; to: string }>(
        `PRAGMA foreign_key_list(${t})`,
      );
      expect(
        fks.some(
          (f) =>
            f.table === "tenants" && f.from === "tenant_id" && f.to === "id",
        ),
        `${t} FK to tenants`,
      ).toBe(true);
    }
  });

  it("a row for an unknown tenant is rejected in every data table", async () => {
    const msg = await rejects(
      "INSERT INTO clients (id, slug, name, tenant_id) VALUES ('cx','nope','N','no-such-tenant')",
    );
    expect(msg).toMatch(/FOREIGN KEY/i);
    expect(
      await rejects(
        "INSERT INTO settings (tenant_id, key, value) VALUES ('no-such-tenant','k','v')",
      ),
    ).toMatch(/FOREIGN KEY/i);
    expect(
      await rejects(
        "INSERT INTO rate_limits (tenant_id, key, window_start) VALUES ('no-such-tenant','k','x')",
      ),
    ).toMatch(/FOREIGN KEY/i);
    expect(
      await rejects(
        "INSERT INTO downloads (id, gallery_id, variant, kind, tenant_id) VALUES ('dx','g1','web','single','no-such-tenant')",
      ),
    ).toMatch(/FOREIGN KEY/i);
  });

  it("an insert that names no tenant lands in tenant #1 (the temporary DEFAULT, removed by T7.2z)", async () => {
    await run(
      "INSERT INTO clients (id, slug, name) VALUES ('c-def','por-defecto','D')",
    );
    expect(
      (await rows("SELECT tenant_id FROM clients WHERE id='c-def'"))[0],
    ).toEqual({ tenant_id: T1 });
    await run("DELETE FROM clients WHERE id='c-def'");
  });
});

describe("T7.2a query plans stay indexed", () => {
  // Binds as many dummy values as the query has numbered parameters.
  const plan = async (q: string, ..._ignored: unknown[]) =>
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

  it("tenant-less slug lookups (the call sites not yet migrated) do not scan", async () => {
    for (const t of ["galleries", "clients"])
      expect(
        await plan(`SELECT id FROM ${t} WHERE slug = ?1 COLLATE NOCASE`, "x"),
        t,
      ).toMatch(/USING (COVERING )?INDEX \w+_slug_nocase_(idx|unique)/);
  });

  it("tenant-less settings / rate_limits key lookups keep their index (the old PK served them)", async () => {
    for (const q of [
      "SELECT value FROM settings WHERE key = ?1",
      "DELETE FROM settings WHERE key = ?1 AND value = ?2",
      "DELETE FROM rate_limits WHERE key = ?1",
      "UPDATE rate_limits SET count = count - 1 WHERE key = ?1 AND count > 0",
      "SELECT window_start FROM rate_limits WHERE key = ?1",
    ])
      expect(await plan(q, "a", "b"), q).toMatch(
        /SEARCH \w+ USING (COVERING )?INDEX/,
      );
  });

  it("tenant-scoped slug lookups and the namespace probes use the per-tenant unique index", async () => {
    for (const t of ["galleries", "clients"])
      expect(
        await plan(
          `SELECT 1 FROM ${t} WHERE tenant_id = ?1 AND slug = ?2 COLLATE NOCASE`,
          T1,
          "x",
        ),
        t,
      ).toMatch(/USING (COVERING )?INDEX \w+_slug_nocase_unique/);
  });

  it("the gallery-scoped lookups of the hot paths keep their indexes", async () => {
    for (const q of [
      "SELECT id FROM photos WHERE gallery_id = ?1 AND set_name = ?2 ORDER BY sort",
      "SELECT 1 FROM visitors WHERE gallery_id = ?1 AND email = ?2 COLLATE NOCASE",
      "SELECT 1 FROM downloads WHERE gallery_id = ?1 AND created_at > ?2",
      "SELECT 1 FROM gallery_views WHERE gallery_id = ?1 AND ip_hash = ?2 AND created_at > ?3",
      "SELECT 1 FROM favorites WHERE gallery_id = ?1 AND visitor_id = ?2",
      "SELECT 1 FROM photo_approvals WHERE gallery_id = ?1 AND visitor_id = ?2",
      "SELECT 1 FROM settings WHERE key = ?1",
    ] as const) {
      const p = await plan(q);
      expect(p, q).not.toMatch(
        /SCAN (photos|visitors|downloads|gallery_views|favorites|photo_approvals)\b/,
      );
    }
  });
});

describe("T7.2a temporary global uniqueness of settings / rate_limits keys", () => {
  // The key-only UNIQUE indexes exist for the deploy window (OLD code runs
  // `ON CONFLICT(key)` on the new schema). T7.2z drops them BEFORE a second
  // tenant exists; until then the same key cannot live in two tenants.
  it("documents it: the same settings / rate_limits key in two tenants is rejected", async () => {
    await run(
      "INSERT INTO settings (tenant_id, key, value) VALUES (?1,'g-key','v')",
      T1,
    );
    expect(
      await rejects(
        "INSERT INTO settings (tenant_id, key, value) VALUES (?1,'g-key','v')",
        T2,
      ),
    ).toMatch(/UNIQUE/i);
    await run(
      "INSERT INTO rate_limits (tenant_id, key, window_start) VALUES (?1,'g-rk','x')",
      T1,
    );
    expect(
      await rejects(
        "INSERT INTO rate_limits (tenant_id, key, window_start) VALUES (?1,'g-rk','x')",
        T2,
      ),
    ).toMatch(/UNIQUE/i);
    await run("DELETE FROM settings WHERE key = 'g-key'");
    await run("DELETE FROM rate_limits WHERE key = 'g-rk'");
  });

  it("both the OLD (key) and the NEW (tenant_id, key) conflict targets resolve", async () => {
    for (const target of ["key", "tenant_id, key"]) {
      for (const v of ["1", "2"])
        await run(
          `INSERT INTO settings (key, value) VALUES ('both','${v}') ON CONFLICT(${target}) DO UPDATE SET value = excluded.value`,
        );
      await run(
        `INSERT INTO rate_limits (key, window_start) VALUES ('both','x') ON CONFLICT(${target}) DO UPDATE SET count = count + 1`,
      );
    }
    await run("DELETE FROM settings WHERE key = 'both'");
    await run("DELETE FROM rate_limits WHERE key = 'both'");
  });
});

describe("T7.2a uniqueness per tenant", () => {
  // Simulates the T7.2z end state: the temporary key-only UNIQUE indexes are
  // gone, so settings / rate_limits are really keyed per tenant.
  beforeAll(async () => {
    await run("DROP INDEX settings_key_idx");
    await run("DROP INDEX rate_limits_key_idx");
  });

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

  it("two tenants may use the same gallery slug; one tenant may not (case-insensitive)", async () => {
    await gal("u-g1", T1, "misma", "u-f1");
    await gal("u-g2", T2, "misma", "u-f2");
    expect(
      await rejects(
        "INSERT INTO galleries (id, slug, title, drive_folder_id) VALUES ('u-g3','MISMA','T','u-f3')",
      ),
    ).toMatch(/UNIQUE/i);
    expect(
      await rejects(
        "INSERT INTO galleries (id, tenant_id, slug, title, drive_folder_id) VALUES ('u-g4',?1,'Misma','T','u-f4')",
        T2,
      ),
    ).toMatch(/UNIQUE/i);
  });

  it("two tenants may use the same client slug; one tenant may not", async () => {
    await cli("u-c1", T1, "cliente");
    await cli("u-c2", T2, "cliente");
    expect(
      await rejects(
        "INSERT INTO clients (id, tenant_id, slug, name) VALUES ('u-c3',?1,'cliente','N')",
        T1,
      ),
    ).toMatch(/UNIQUE/i);
  });

  it("the slug namespace is per tenant: a gallery slug may equal a client slug of ANOTHER tenant only", async () => {
    await cli("n-c1", T1, "ns-uno");
    expect(
      await rejects(
        "INSERT INTO galleries (id, tenant_id, slug, title, drive_folder_id) VALUES ('n-g1',?1,'NS-UNO','T','n-f1')",
        T1,
      ),
    ).toMatch(/slug_taken/);
    await gal("n-g2", T2, "ns-uno", "n-f2");
    // the other direction
    await gal("n-g3", T1, "ns-dos", "n-f3");
    expect(
      await rejects(
        "INSERT INTO clients (id, tenant_id, slug, name) VALUES ('n-c2',?1,'Ns-Dos','N')",
        T1,
      ),
    ).toMatch(/slug_taken/);
    await cli("n-c3", T2, "ns-dos");
  });

  it("the slug namespace triggers also guard UPDATE of the slug", async () => {
    await cli("m-c1", T1, "mu-cli");
    await gal("m-g1", T1, "mu-gal", "m-f1");
    expect(
      await rejects("UPDATE galleries SET slug = 'MU-CLI' WHERE id = 'm-g1'"),
    ).toMatch(/slug_taken/);
    expect(
      await rejects("UPDATE clients SET slug = 'mu-gal' WHERE id = 'm-c1'"),
    ).toMatch(/slug_taken/);
    // updating to a slug that exists only in another tenant is fine
    await gal("m-g2", T2, "mu-solo", "m-f2");
    await run("UPDATE clients SET slug = 'mu-solo' WHERE id = 'm-c1'");
    // own slug re-written (no collision with itself)
    await run("UPDATE clients SET slug = 'mu-solo' WHERE id = 'm-c1'");
  });

  it("moving a row to another tenant re-checks the namespace", async () => {
    await cli("x-c1", T1, "mv-slug");
    await gal("x-g1", T2, "mv-slug", "x-f1");
    expect(
      await rejects(
        "UPDATE galleries SET tenant_id = ?1 WHERE id = 'x-g1'",
        T1,
      ),
    ).toMatch(/slug_taken|UNIQUE/i);
  });

  it("a Drive folder cannot be bound twice, not even by two tenants (global unique, deliberate)", async () => {
    await gal("f-g1", T1, "f-uno", "shared-folder");
    expect(
      await rejects(
        "INSERT INTO galleries (id, tenant_id, slug, title, drive_folder_id) VALUES ('f-g2',?1,'f-dos','T','shared-folder')",
        T2,
      ),
    ).toMatch(/UNIQUE/i);
  });

  it("two tenants may keep the same photo folder names, the same round numbers and the same e-mail", async () => {
    await gal("s-g1", T1, "s-uno", "s-f1");
    await gal("s-g2", T2, "s-dos", "s-f2");
    for (const [g, t, p] of [
      ["s-g1", T1, "s-p1"],
      ["s-g2", T2, "s-p2"],
    ] as const) {
      await run(
        "INSERT INTO photos (id, tenant_id, gallery_id, set_name, base_name, drive_highres_id) VALUES (?1,?2,?3,'Highlights','IMG_0001','h')",
        p,
        t,
        g,
      );
      await run(
        "INSERT INTO delivery_rounds (id, tenant_id, gallery_id, number) VALUES (?1,?2,?3,1)",
        `${p}-r`,
        t,
        g,
      );
      await run(
        "INSERT INTO visitors (id, tenant_id, gallery_id, email) VALUES (?1,?2,?3,'same@x.co')",
        `${p}-v`,
        t,
        g,
      );
    }
    // inside one gallery the old uniqueness still holds
    expect(
      await rejects(
        "INSERT INTO photos (id, tenant_id, gallery_id, set_name, base_name, drive_highres_id) VALUES ('s-dup',?1,'s-g1','Highlights','IMG_0001','h')",
        T1,
      ),
    ).toMatch(/UNIQUE/i);
  });

  it("settings, rate_limits and ignored_folders are keyed per tenant", async () => {
    for (const t of [T1, T2]) {
      await run(
        "INSERT INTO settings (tenant_id, key, value) VALUES (?1,'k-same','v')",
        t,
      );
      await run(
        "INSERT INTO rate_limits (tenant_id, key, count, window_start) VALUES (?1,'rk-same',1,'2026-01-01T00:00:00Z')",
        t,
      );
      await run(
        "INSERT INTO ignored_folders (tenant_id, drive_folder_id) VALUES (?1,'ig-same')",
        t,
      );
    }
    expect(
      await rejects(
        "INSERT INTO settings (tenant_id, key, value) VALUES (?1,'k-same','w')",
        T2,
      ),
    ).toMatch(/UNIQUE|PRIMARY/i);
    expect(
      await rejects(
        "INSERT INTO rate_limits (tenant_id, key, window_start) VALUES (?1,'rk-same','x')",
        T1,
      ),
    ).toMatch(/UNIQUE|PRIMARY/i);
    expect(
      await rejects(
        "INSERT INTO ignored_folders (tenant_id, drive_folder_id) VALUES (?1,'ig-same')",
        T1,
      ),
    ).toMatch(/UNIQUE|PRIMARY/i);
  });

  it("the legacy upsert forms keep working for tenant #1 (the DEFAULT)", async () => {
    await run(
      "INSERT INTO settings (key, value) VALUES ('legacy','1') ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value",
    );
    await run(
      "INSERT INTO settings (key, value) VALUES ('legacy','2') ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value",
    );
    expect(await rows("SELECT value FROM settings WHERE key='legacy'")).toEqual(
      [{ value: "2" }],
    );
    await run(
      "INSERT OR IGNORE INTO ignored_folders (drive_folder_id, deleted_at) VALUES ('legacy-f','2026-01-01T00:00:00Z')",
    );
    await run(
      "INSERT OR IGNORE INTO ignored_folders (drive_folder_id, deleted_at) VALUES ('legacy-f','2026-02-01T00:00:00Z')",
    );
    expect(
      await rows(
        "SELECT deleted_at FROM ignored_folders WHERE drive_folder_id='legacy-f'",
      ),
    ).toEqual([{ deleted_at: "2026-01-01T00:00:00Z" }]);
  });
});

describe("T7.2a cross-tenant foreign keys are rejected", () => {
  beforeAll(async () => {
    const g = (id: string, t: string) =>
      run(
        "INSERT INTO galleries (id, tenant_id, slug, title, drive_folder_id) VALUES (?1,?2,?1,'T',?1)",
        id,
        t,
      );
    await g("x1-g", T1);
    await g("x2-g", T2);
    await run(
      "INSERT INTO photos (id, tenant_id, gallery_id, base_name, drive_highres_id) VALUES ('x1-p',?1,'x1-g','A','h'), ('x1-p2',?1,'x1-g','B','h')",
      T1,
    );
    await run(
      "INSERT INTO visitors (id, tenant_id, gallery_id, email) VALUES ('x1-v',?1,'x1-g','a@x.co')",
      T1,
    );
    await run(
      "INSERT INTO delivery_rounds (id, tenant_id, gallery_id, number) VALUES ('x1-r',?1,'x1-g',1)",
      T1,
    );
    await run(
      "INSERT INTO photo_versions (photo_id, tenant_id, gallery_id, version, drive_highres_id) VALUES ('x1-p',?1,'x1-g',1,'h')",
      T1,
    );
    await run(
      "INSERT INTO clients (id, tenant_id, slug, name) VALUES ('x1-c',?1,'x1-c','C')",
      T1,
    );
  });

  it("a photo / visitor / round of tenant 2 cannot point at a gallery of tenant 1", async () => {
    for (const [sql, ...b] of [
      [
        "INSERT INTO photos (id, tenant_id, gallery_id, base_name, drive_highres_id) VALUES ('bad1',?1,'x1-g','Z','h')",
        T2,
      ],
      [
        "INSERT INTO visitors (id, tenant_id, gallery_id, email) VALUES ('bad2',?1,'x1-g','a@x.co')",
        T2,
      ],
      [
        "INSERT INTO delivery_rounds (id, tenant_id, gallery_id, number) VALUES ('bad3',?1,'x1-g',9)",
        T2,
      ],
    ] as [string, ...unknown[]][])
      expect(await rejects(sql, ...b), sql).toMatch(/FOREIGN KEY/i);
  });

  it("a version, favorite or approval cannot mix tenants", async () => {
    for (const [sql, ...b] of [
      [
        "INSERT INTO photo_versions (photo_id, tenant_id, gallery_id, version, drive_highres_id) VALUES ('x1-p',?1,'x1-g',2,'h')",
        T2,
      ],
      [
        "INSERT INTO favorites (tenant_id, gallery_id, visitor_id, photo_id) VALUES (?1,'x1-g','x1-v','x1-p2')",
        T2,
      ],
      [
        "INSERT INTO photo_approvals (tenant_id, gallery_id, photo_id, version, visitor_id) VALUES (?1,'x1-g','x1-p',1,'x1-v')",
        T2,
      ],
    ] as [string, ...unknown[]][])
      expect(await rejects(sql, ...b), sql).toMatch(/FOREIGN KEY/i);
    // the same rows with the right tenant are accepted
    await run(
      "INSERT INTO favorites (tenant_id, gallery_id, visitor_id, photo_id) VALUES (?1,'x1-g','x1-v','x1-p2')",
      T1,
    );
    await run(
      "INSERT INTO photo_approvals (tenant_id, gallery_id, photo_id, version, visitor_id) VALUES (?1,'x1-g','x1-p',1,'x1-v')",
      T1,
    );
  });

  it("a version cannot take a round of another gallery or tenant", async () => {
    await run(
      "INSERT INTO photo_versions (photo_id, tenant_id, gallery_id, version, round_id, drive_highres_id) VALUES ('x1-p2',?1,'x1-g',1,'x1-r','h')",
      T1,
    );
    expect(
      await rejects(
        "UPDATE photo_versions SET round_id = 'x1-r', tenant_id = ?1 WHERE photo_id = 'x1-p'",
        T2,
      ),
    ).toMatch(/FOREIGN KEY/i);
  });

  it("an album cannot be assigned a client of another tenant", async () => {
    expect(
      await rejects(
        "UPDATE galleries SET client_id = 'x1-c' WHERE id = 'x2-g'",
      ),
    ).toMatch(/client_tenant_mismatch/);
    expect(
      await rejects(
        "INSERT INTO galleries (id, tenant_id, slug, title, drive_folder_id, client_id) VALUES ('bad4',?1,'bad4','T','bad4','x1-c')",
        T2,
      ),
    ).toMatch(/client_tenant_mismatch/);
    await run("UPDATE galleries SET client_id = 'x1-c' WHERE id = 'x1-g'");
  });

  it("a nonexistent client is still an FK error (unchanged behaviour)", async () => {
    expect(
      await rejects(
        "UPDATE galleries SET client_id = 'ghost' WHERE id = 'x1-g'",
      ),
    ).toMatch(/FOREIGN KEY/i);
  });

  it("cascades still work: deleting a gallery deletes its photos, versions, favorites and approvals; deleting a client unassigns", async () => {
    await run("DELETE FROM clients WHERE id = 'x1-c'");
    expect(
      await rows("SELECT client_id FROM galleries WHERE id = 'x1-g'"),
    ).toEqual([{ client_id: null }]);
    await run("DELETE FROM galleries WHERE id = 'x1-g'");
    for (const t of [
      "photos",
      "visitors",
      "delivery_rounds",
      "photo_versions",
      "favorites",
      "photo_approvals",
    ])
      expect(
        await rows(`SELECT 1 FROM ${t} WHERE gallery_id = 'x1-g'`),
        t,
      ).toEqual([]);
    expect(await rows("PRAGMA foreign_key_check")).toEqual([]);
  });
});

describe("T7.2a triggers behave as before, per tenant", () => {
  it("pin_epoch counts PIN changes of that client only", async () => {
    await run(
      "INSERT INTO clients (id, tenant_id, slug, name) VALUES ('pe1',?1,'pe-1','N'), ('pe2',?2,'pe-2','N')",
      T1,
      T2,
    );
    await run("UPDATE clients SET pin_hash = 'a' WHERE id = 'pe1'");
    await run("UPDATE clients SET pin_hash = 'b' WHERE id = 'pe1'");
    await run("UPDATE clients SET pin_hash = 'b' WHERE id = 'pe1'");
    await run("UPDATE clients SET pin_hash = 'a' WHERE id = 'pe2'");
    expect(
      await rows(
        "SELECT id, pin_epoch FROM clients WHERE id IN ('pe1','pe2') ORDER BY id",
      ),
    ).toEqual([
      { id: "pe1", pin_epoch: 2 },
      { id: "pe2", pin_epoch: 1 },
    ]);
  });

  it("deleting a round keeps its versions and only nulls round_id", async () => {
    await run(
      "INSERT INTO galleries (id, tenant_id, slug, title, drive_folder_id) VALUES ('rd-g',?1,'rd-g','T','rd-f')",
      T2,
    );
    await run(
      "INSERT INTO photos (id, tenant_id, gallery_id, base_name, drive_highres_id) VALUES ('rd-p',?1,'rd-g','A','h')",
      T2,
    );
    await run(
      "INSERT INTO delivery_rounds (id, tenant_id, gallery_id, number) VALUES ('rd-r',?1,'rd-g',1)",
      T2,
    );
    await run(
      "INSERT INTO photo_versions (photo_id, tenant_id, gallery_id, version, round_id, drive_highres_id) VALUES ('rd-p',?1,'rd-g',1,'rd-r','h')",
      T2,
    );
    await run("DELETE FROM delivery_rounds WHERE id = 'rd-r'");
    expect(
      await rows(
        "SELECT round_id, gallery_id, tenant_id FROM photo_versions WHERE photo_id = 'rd-p'",
      ),
    ).toEqual([{ round_id: null, gallery_id: "rd-g", tenant_id: T2 }]);
  });

  it("the cover triggers still demand a photo of the same gallery, and clear the cover when it goes", async () => {
    await run(
      "INSERT INTO galleries (id, tenant_id, slug, title, drive_folder_id) VALUES ('cv-g',?1,'cv-g','T','cv-f'), ('cv-h',?1,'cv-h','T','cv-i')",
      T1,
    );
    await run(
      "INSERT INTO photos (id, tenant_id, gallery_id, base_name, drive_highres_id) VALUES ('cv-p',?1,'cv-g','A','h'), ('cv-q',?1,'cv-h','A','h')",
      T1,
    );
    expect(
      await rejects(
        "UPDATE galleries SET cover_photo_id = 'cv-q' WHERE id = 'cv-g'",
      ),
    ).toMatch(/same gallery/);
    expect(
      await rejects(
        "UPDATE galleries SET cover_photo_id_mobile = 'cv-q' WHERE id = 'cv-g'",
      ),
    ).toMatch(/same gallery/);
    await run("UPDATE galleries SET cover_photo_id = 'cv-p' WHERE id = 'cv-g'");
    await run("DELETE FROM photos WHERE id = 'cv-p'");
    expect(
      await rows("SELECT cover_photo_id FROM galleries WHERE id = 'cv-g'"),
    ).toEqual([{ cover_photo_id: null }]);
  });

  it("warm_stamp: a photo change bumps the stamp and clears warm_idle of ITS tenant only", async () => {
    await run(
      "INSERT INTO galleries (id, tenant_id, slug, title, drive_folder_id) VALUES ('w-g1',?1,'w-g1','T','w-f1'), ('w-g2',?2,'w-g2','T','w-f2')",
      T1,
      T2,
    );
    for (const t of [T1, T2]) {
      await run(
        "DELETE FROM settings WHERE tenant_id = ?1 AND key IN ('warm_stamp','warm_idle')",
        t,
      );
      await run(
        "INSERT INTO settings (tenant_id, key, value) VALUES (?1,'warm_idle','2099-01-01T00:00:00Z'), (?1,'warm_stamp','old')",
        t,
      );
    }
    const get = async (t: string, k: string) =>
      (
        await rows<{ value: string }>(
          "SELECT value FROM settings WHERE tenant_id = ?1 AND key = ?2",
          t,
          k,
        )
      )[0]?.value;
    await run(
      "INSERT INTO photos (id, tenant_id, gallery_id, base_name, drive_highres_id) VALUES ('w-p1',?1,'w-g1','A','h')",
      T1,
    );
    expect(await get(T1, "warm_idle")).toBeUndefined();
    expect(await get(T1, "warm_stamp")).not.toBe("old");
    expect(await get(T2, "warm_idle")).toBe("2099-01-01T00:00:00Z");
    expect(await get(T2, "warm_stamp")).toBe("old");
    // update path (drive_web_id changes) and the gallery mode path, tenant 2
    await run(
      "INSERT INTO photos (id, tenant_id, gallery_id, base_name, drive_highres_id) VALUES ('w-p2',?1,'w-g2','A','h')",
      T2,
    );
    await run(
      "UPDATE settings SET value='old' WHERE tenant_id = ?1 AND key = 'warm_stamp'",
      T2,
    );
    await run("UPDATE photos SET drive_web_id = 'x' WHERE id = 'w-p2'");
    expect(await get(T2, "warm_stamp")).not.toBe("old");
    await run(
      "UPDATE settings SET value='old' WHERE tenant_id = ?1 AND key = 'warm_stamp'",
      T2,
    );
    await run("UPDATE galleries SET mode = 'proofing' WHERE id = 'w-g2'");
    expect(await get(T2, "warm_stamp")).not.toBe("old");
    expect(await get(T1, "warm_stamp")).not.toBe("old");
  });

  it("a single-tenant database behaves exactly as before: no tenant named, the stamp lands in tenant #1", async () => {
    await run(
      "DELETE FROM settings WHERE key IN ('warm_stamp','warm_idle') AND tenant_id = ?1",
      T1,
    );
    await run(
      "INSERT INTO galleries (id, slug, title, drive_folder_id) VALUES ('l-g','l-g','T','l-f')",
    );
    await run(
      "INSERT INTO photos (id, gallery_id, base_name, drive_highres_id) VALUES ('l-p','l-g','A','h')",
    );
    expect(
      await rows(
        "SELECT tenant_id FROM settings WHERE key = 'warm_stamp' AND tenant_id = ?1",
        T1,
      ),
    ).toHaveLength(1);
  });
});
