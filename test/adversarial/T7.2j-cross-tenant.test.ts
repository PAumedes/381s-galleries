import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { TENANT_1_ID as T1 } from "../../app/lib/constants";
import {
  deleteGallery,
  readPending,
  reincludeFolder,
} from "../../app/lib/server/gallery-delete";
import { migrateDb, resetTables } from "../support/d1";

const T2 = "00000000-0000-4000-8000-000000000002";
const GA = "aaaaaaaa-0000-4000-8000-00000000000a";
const GB = "bbbbbbbb-0000-4000-8000-00000000000b";
const run = (sql: string, ...b: unknown[]) =>
  env.DB.prepare(sql)
    .bind(...b)
    .run();
const n = async (sql: string, ...b: unknown[]) =>
  (await env.DB.prepare(sql)
    .bind(...b)
    .first<{ n: number }>())!.n;

function spyR2() {
  const r2: string[] = [];
  const CACHE = new Proxy(env.CACHE, {
    get(t, p) {
      if (p === "delete")
        return async (k: string | string[]) => {
          r2.push(...(Array.isArray(k) ? k : [k]));
        };
      const v = (t as never)[p];
      return typeof v === "function"
        ? (v as (...a: unknown[]) => unknown).bind(t)
        : v;
    },
  });
  return { e: { ...env, CACHE } as Env, r2 };
}

beforeAll(async () => {
  await migrateDb();
  await run(
    "INSERT OR IGNORE INTO tenants (id, subdomain, name, timezone, locale) VALUES (?1, 'dos', 'Dos', 'UTC', 'es')",
    T2,
  );
});
beforeEach(async () => {
  vi.spyOn(Math, "random").mockReturnValue(0.99);
  await resetTables(
    "photo_approvals",
    "favorites",
    "downloads",
    "gallery_views",
    "visitors",
    "photo_versions",
    "delivery_rounds",
    "photos",
    "galleries",
    "rate_limits",
    "settings",
    "ignored_folders",
  );
  for (const [t, g, f] of [
    [T1, GA, "fa"],
    [T2, GB, "fb"],
  ] as const)
    await run(
      "INSERT INTO galleries (id, drive_folder_id, slug, title, status, tenant_id) VALUES (?1, ?2, 'boda', 'B', 'published', ?3)",
      g,
      f,
      t,
    );
});

describe("T7.2j adversarial", () => {
  it("B rows that merely MENTION A's gallery id / token survive A's delete", async () => {
    await run(
      "INSERT INTO rate_limits (key, count, window_start, tenant_id) VALUES (?1, 1, 0, ?2), ('dlj:toka', 1, 0, ?2)",
      `pin:1.2.3.4:${GA}`,
      T2,
    );
    await run(
      "INSERT INTO photos (id, gallery_id, base_name, drive_highres_id, tenant_id) VALUES ('pb', ?1, 'x', 'h', ?2)",
      GB,
      T2,
    );
    await run(
      "INSERT INTO visitors (id, gallery_id, email, tenant_id) VALUES ('vb', ?1, 'b@x', ?2)",
      GB,
      T2,
    );
    await run(
      "INSERT INTO downloads (id, gallery_id, photo_id, visitor_id, variant, kind, token_id, ip_hash, tenant_id) VALUES ('db', ?1, 'pb', 'vb', 'web', 'single', 'tokb', 'h', ?2)",
      GB,
      T2,
    );
    await run(
      "INSERT INTO photos (id, gallery_id, base_name, drive_highres_id, tenant_id) VALUES ('pa', ?1, 'x', 'h', ?2)",
      GA,
      T1,
    );
    await run(
      "INSERT INTO visitors (id, gallery_id, email, tenant_id) VALUES ('va', ?1, 'a@x', ?2)",
      GA,
      T1,
    );
    await run(
      "INSERT INTO downloads (id, gallery_id, photo_id, visitor_id, variant, kind, token_id, ip_hash, tenant_id) VALUES ('da', ?1, 'pa', 'va', 'web', 'single', 'toka', 'h', ?2)",
      GA,
      T1,
    );
    await run(
      "INSERT INTO settings (tenant_id, key, value) VALUES (?1, ?2, 'x'), (?1, ?3, 'x')",
      T2,
      `warm_cursor:${GA}`,
      `warm_pending:${GA}`,
    );
    const { e } = spyR2();
    expect(await deleteGallery(e, T1, GA)).toBe("deleted");
    expect(
      await n("SELECT COUNT(*) n FROM rate_limits WHERE tenant_id=?1", T2),
    ).toBe(2);
    expect(
      await n(
        "SELECT COUNT(*) n FROM settings WHERE tenant_id=?1 AND key LIKE 'warm_%' AND key<>'warm_stamp'",
        T2,
      ),
    ).toBe(2);
    expect(
      await n("SELECT COUNT(*) n FROM downloads WHERE tenant_id=?1", T2),
    ).toBe(1);
  });

  it("partial deletes (budget 1) with interleaved photo ids and a pending list never touch B", async () => {
    const stmts: string[] = [];
    for (let i = 0; i < 800; i++) {
      const t = i % 2 ? T1 : T2;
      const g = i % 2 ? GA : GB;
      stmts.push(
        `('p${String(i).padStart(4, "0")}','${g}','n${i}','h','${t}')`,
      );
    }
    for (let i = 0; i < stmts.length; i += 40)
      await run(
        `INSERT INTO photos (id, gallery_id, base_name, drive_highres_id, tenant_id) VALUES ${stmts.slice(i, i + 40).join(",")}`,
      );
    await run(
      "INSERT INTO settings (tenant_id, key, value) VALUES (?1,'r2_pending_deletes','[\"oldB\"]')",
      T2,
    );
    const { e, r2 } = spyR2();
    let out = "continue";
    for (let i = 0; i < 10 && out !== "deleted"; i++)
      out = await deleteGallery(e, T1, GA, { r2CallsMax: 1 });
    expect(out).toBe("deleted");
    expect(
      await n("SELECT COUNT(*) n FROM photos WHERE tenant_id=?1", T2),
    ).toBe(400);
    // keys are `t/<tenant>/p0001/thumb` and, for tenant #1, the legacy `p0001/thumb`
    expect(
      r2.every(
        (k) =>
          Number(k.replace(/^t\/[0-9a-f-]{36}\//, "").slice(1, 5)) % 2 === 1,
      ),
    ).toBe(true);
    expect(await readPending(e, T2)).toEqual(["oldB"]);
  });

  it("B's own tombstone of the same folder id survives A's delete and reinclude", async () => {
    await run(
      "INSERT INTO ignored_folders (tenant_id, drive_folder_id, deleted_at) VALUES (?1,'fa','2020-01-01T00:00:00.000Z')",
      T2,
    );
    const { e } = spyR2();
    await deleteGallery(e, T1, GA);
    expect(
      await env.DB.prepare(
        "SELECT deleted_at d FROM ignored_folders WHERE tenant_id=?1 AND drive_folder_id='fa'",
      )
        .bind(T2)
        .first<{ d: string }>(),
    ).toEqual({ d: "2020-01-01T00:00:00.000Z" });
    expect(await reincludeFolder(e, T1, "fa")).toBe(true);
    expect(
      await n("SELECT COUNT(*) n FROM ignored_folders WHERE tenant_id=?1", T2),
    ).toBe(1);
  });

  it("unknown tenant id: delete fails closed without leaving a lock row", async () => {
    const { e } = spyR2();
    const r = await deleteGallery(e, "nope", GA).catch(() => "threw");
    expect(["threw", "not_found"]).toContain(r);
    expect(
      await n("SELECT COUNT(*) n FROM settings WHERE tenant_id='nope'"),
    ).toBe(0);
    expect(await n("SELECT COUNT(*) n FROM galleries WHERE id=?1", GA)).toBe(1);
  });

  it("whitespace-padded tenant id does not match tenant #1 rows", async () => {
    const { e, r2 } = spyR2();
    const r = await deleteGallery(e, ` ${T1}`, GA).catch(() => "threw");
    expect(r).not.toBe("deleted");
    expect(r2).toEqual([]);
    expect(await n("SELECT COUNT(*) n FROM galleries WHERE id=?1", GA)).toBe(1);
  });
});
