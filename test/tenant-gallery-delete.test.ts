import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { TENANT_1_ID as T1 } from "../app/lib/constants";
import {
  deleteGallery,
  folderHandle,
  ignoredFolderIds,
  ignoredFolders,
  isDeleting,
  readPending,
  reincludeByHandle,
  reincludeFolder,
} from "../app/lib/server/gallery-delete";
import { migrateDb, resetTables } from "./support/d1";
import { recordingEnv } from "./support/recording-db";

/** T7.2j: deleting a gallery touches only the rows of its tenant. */
const T2 = "00000000-0000-4000-8000-000000000002";
const GA = "aaaaaaaa-0000-4000-8000-00000000000a";
const GB = "bbbbbbbb-0000-4000-8000-00000000000b";
const TABLES = [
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
] as const;
const run = (sql: string, ...b: unknown[]) =>
  env.DB.prepare(sql)
    .bind(...b)
    .run();
const count = async (table: string, tenant: string) =>
  (await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM ${table} WHERE tenant_id = ?1`,
  )
    .bind(tenant)
    .first<{ n: number }>())!.n;

/** Same slug, same photo names, same folder-less look-alike data in both tenants. */
async function seed(t: string, g: string, folder: string, tag: string) {
  await run(
    "INSERT INTO galleries (id, drive_folder_id, slug, title, status, tenant_id) VALUES (?1, ?2, 'boda', 'Boda', 'published', ?3)",
    g,
    folder,
    t,
  );
  await run(
    "INSERT INTO photos (id, gallery_id, base_name, drive_highres_id, tenant_id) VALUES (?1, ?2, 'IMG1', 'hr', ?3)",
    `ph-${tag}`,
    g,
    t,
  );
  await run(
    "INSERT INTO delivery_rounds (id, gallery_id, number, tenant_id) VALUES (?1, ?2, 1, ?3)",
    `r-${tag}`,
    g,
    t,
  );
  await run(
    "INSERT INTO photo_versions (photo_id, gallery_id, version, round_id, drive_highres_id, tenant_id) VALUES (?1, ?2, 1, NULL, 'h', ?3), (?1, ?2, 2, ?4, 'h2', ?3)",
    `ph-${tag}`,
    g,
    t,
    `r-${tag}`,
  );
  await run(
    "INSERT INTO visitors (id, gallery_id, email, tenant_id) VALUES (?1, ?2, ?3, ?4)",
    `v-${tag}`,
    g,
    `${tag}@x.test`,
    t,
  );
  await run(
    "INSERT INTO favorites (gallery_id, visitor_id, photo_id, tenant_id) VALUES (?1, ?2, ?3, ?4)",
    g,
    `v-${tag}`,
    `ph-${tag}`,
    t,
  );
  await run(
    "INSERT INTO photo_approvals (gallery_id, photo_id, version, visitor_id, tenant_id) VALUES (?1, ?2, 2, ?3, ?4)",
    g,
    `ph-${tag}`,
    `v-${tag}`,
    t,
  );
  await run(
    "INSERT INTO downloads (id, gallery_id, photo_id, visitor_id, variant, kind, token_id, ip_hash, tenant_id) VALUES (?1, ?2, ?3, ?4, 'web', 'single', ?5, 'h', ?6)",
    `d-${tag}`,
    g,
    `ph-${tag}`,
    `v-${tag}`,
    `jti-${tag}`,
    t,
  );
  await run(
    "INSERT INTO gallery_views (gallery_id, visitor_id, ip_hash, tenant_id) VALUES (?1, ?2, 'h', ?3)",
    g,
    `v-${tag}`,
    t,
  );
  await run(
    "INSERT INTO rate_limits (key, count, window_start, tenant_id) VALUES (?1, 1, 0, ?2), (?3, 1, 0, ?2)",
    `pinG:${g}`,
    t,
    `dlj:jti-${tag}`,
  );
  await run(
    "INSERT INTO settings (key, value, tenant_id) VALUES (?1, 'x', ?3), (?2, 'x', ?3)",
    `warm_cursor:${g}`,
    `warm_pending:${g}`,
    t,
  );
}

const PHOTO_TABLES = TABLES.filter(
  (t) => !["settings", "ignored_folders", "rate_limits"].includes(t),
);

beforeAll(async () => {
  await migrateDb();
  await run(
    "INSERT OR IGNORE INTO tenants (id, subdomain, name, timezone, locale) VALUES (?1, 'dos', 'Dos', 'UTC', 'es')",
    T2,
  );
});
beforeEach(async () => {
  vi.spyOn(Math, "random").mockReturnValue(0.99);
  await resetTables(...TABLES);
  await seed(T1, GA, "folder-a", "a");
  await seed(T2, GB, "folder-b", "b");
});

function spyR2() {
  const r2: string[] = [];
  const CACHE = new Proxy(env.CACHE, {
    get(t, p) {
      if (p === "delete")
        return async (k: string | string[]) => {
          r2.push(...(Array.isArray(k) ? k : [k]));
        };
      if (p === "list")
        return async () => {
          throw new Error("never list a shared prefix");
        };
      const v = (t as never)[p];
      return typeof v === "function"
        ? (v as (...a: unknown[]) => unknown).bind(t)
        : v;
    },
  });
  return { e: { ...env, CACHE } as Env, r2 };
}

describe("T7.2j deleteGallery is tenant-scoped", () => {
  it("deleting A's gallery leaves every row of B intact (both ways)", async () => {
    const before = Object.fromEntries(
      await Promise.all(TABLES.map(async (t) => [t, await count(t, T2)])),
    );
    const { e } = spyR2();
    expect(await deleteGallery(e, T1, GA)).toBe("deleted");
    for (const t of PHOTO_TABLES) expect(await count(t, T1)).toBe(0);
    expect(await count("rate_limits", T1)).toBe(0);
    const left = await env.DB.prepare(
      "SELECT key FROM settings WHERE tenant_id = ?1 AND key LIKE 'warm_%' AND key <> 'warm_stamp'",
    )
      .bind(T1)
      .all();
    expect(left.results).toEqual([]);
    for (const t of TABLES) expect(await count(t, T2)).toBe(before[t]);
    expect(await count("ignored_folders", T1)).toBe(1);
    expect(await count("ignored_folders", T2)).toBe(0);
    expect(await deleteGallery(e, T2, GB)).toBe("deleted");
    for (const t of PHOTO_TABLES) expect(await count(t, T2)).toBe(0);
    expect(await count("ignored_folders", T2)).toBe(1);
    expect(await count("ignored_folders", T1)).toBe(1);
  });

  it("B's rate-limit rows naming A's gallery id or A's download token survive; B's own tombstone of the same folder too", async () => {
    await run(
      "INSERT INTO rate_limits (key, count, window_start, tenant_id) VALUES (?1, 1, 0, ?3), (?2, 1, 0, ?3), ('dlj:jti-a', 1, 0, ?3)",
      `pinG:${GA}`,
      `pin:1.2.3.4:${GA}`,
      T2,
    );
    await run(
      "INSERT INTO settings (tenant_id, key, value) VALUES (?1, ?2, 'x'), (?1, ?3, 'x')",
      T2,
      `warm_cursor:${GA}`,
      `warm_pending:${GA}`,
    );
    await run(
      "INSERT INTO ignored_folders (tenant_id, drive_folder_id, deleted_at) VALUES (?1, 'folder-a', '2026-01-01T00:00:00.000Z')",
      T2,
    );
    expect(await deleteGallery(env as Env, T1, GA)).toBe("deleted");
    const keys = async (table: string, t: string) =>
      (
        await env.DB.prepare(`SELECT key FROM ${table} WHERE tenant_id = ?1`)
          .bind(t)
          .all<{ key: string }>()
      ).results.map((r) => r.key);
    const rl = await keys("rate_limits", T2);
    expect(rl).toEqual(
      expect.arrayContaining([
        `pinG:${GA}`,
        `pin:1.2.3.4:${GA}`,
        "dlj:jti-a",
        `pinG:${GB}`,
        "dlj:jti-b",
      ]),
    );
    expect(await keys("settings", T2)).toEqual(
      expect.arrayContaining([`warm_cursor:${GA}`, `warm_pending:${GA}`]),
    );
    expect(await count("ignored_folders", T2)).toBe(1);
    expect(await keys("rate_limits", T1)).toEqual([]);
  });

  it("a gallery id of another tenant is not_found before any R2 delete or write", async () => {
    const { e, r2 } = spyR2();
    const rows = (await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM galleries",
    ).first<{ n: number }>())!.n;
    expect(await deleteGallery(e, T2, GA)).toBe("not_found");
    expect(await deleteGallery(e, T1, GB)).toBe("not_found");
    expect(r2).toEqual([]);
    expect(await count("ignored_folders", T1)).toBe(0);
    expect(await count("ignored_folders", T2)).toBe(0);
    const g = await env.DB.prepare(
      "SELECT status FROM galleries WHERE id IN (?1, ?2)",
    )
      .bind(GA, GB)
      .all<{ status: string }>();
    expect(g.results.map((r) => r.status)).toEqual(["published", "published"]);
    expect(
      (await env.DB.prepare("SELECT COUNT(*) AS n FROM galleries").first<{
        n: number;
      }>())!.n,
    ).toBe(rows);
  });

  it("R2 deletes only the keys of the gallery's own photos and versions", async () => {
    const { e, r2 } = spyR2();
    await deleteGallery(e, T1, GA);
    // Tenant #1: each key under its prefix, and the legacy (unprefixed) one (T7.3).
    const names = [
      "ph-a/thumb",
      "ph-a/view-sm",
      "ph-a/view-lg",
      "ph-a/v2/thumb",
      "ph-a/v2/view-sm",
      "ph-a/v2/view-lg",
    ];
    expect(r2.sort()).toEqual(
      [...names.map((n) => `t/${T1}/${n}`), ...names].sort(),
    );
  });

  it("the pending R2 list and the sync lock are the tenant's own", async () => {
    await run(
      "INSERT INTO settings (tenant_id, key, value) VALUES (?1, 'r2_pending_deletes', '[\"oldA\"]'), (?2, 'r2_pending_deletes', '[\"oldB\"]')",
      T1,
      T2,
    );
    await run(
      "INSERT INTO settings (tenant_id, key, value) VALUES (?1, 'sync_lock', '9999-01-01T00:00:00.000Z|a')",
      T1,
    );
    const { e, r2 } = spyR2();
    expect(await deleteGallery(e, T1, GA)).toBe("busy");
    expect(await deleteGallery(e, T2, GB)).toBe("deleted");
    expect(r2.some((k) => k.startsWith(`t/${T2}/oldB/`))).toBe(true);
    expect(r2.every((k) => k.startsWith(`t/${T2}/`))).toBe(true);
    expect(r2.some((k) => k.includes("oldA/"))).toBe(false);
    expect(await readPending(e, T1)).toEqual(["oldA"]);
    expect(await readPending(e, T2)).toEqual([]);
  });

  it("the tombstone is per tenant: the same Drive folder name in two tenants stays independent", async () => {
    await run(
      "INSERT INTO ignored_folders (tenant_id, drive_folder_id, deleted_at) VALUES (?1, 'shared-name', '2026-01-01T00:00:00.000Z'), (?2, 'shared-name', '2026-01-02T00:00:00.000Z')",
      T1,
      T2,
    );
    expect([...(await ignoredFolderIds(env as Env, T1))].sort()).toEqual([
      "shared-name",
    ]);
    await deleteGallery(env as Env, T1, GA);
    expect([...(await ignoredFolderIds(env as Env, T1))].sort()).toEqual([
      "folder-a",
      "shared-name",
    ]);
    expect([...(await ignoredFolderIds(env as Env, T2))]).toEqual([
      "shared-name",
    ]);
    expect(await isDeleting(env as Env, T2, "folder-a")).toBe(false);
    expect(await isDeleting(env as Env, T1, "folder-a")).toBe(true);
    expect(
      (await ignoredFolders(env as Env, T2)).map((f) => f.driveFolderId),
    ).toEqual(["shared-name"]);
    // B cannot re-include A's folder (by id or by handle), A re-includes its own only.
    expect(await reincludeFolder(env as Env, T2, "folder-a")).toBe(false);
    expect(
      await reincludeByHandle(
        env as Env,
        T2,
        await folderHandle(env as Env, "folder-a"),
      ),
    ).toBe(false);
    expect(await count("ignored_folders", T1)).toBe(2);
    expect(await reincludeFolder(env as Env, T1, "shared-name")).toBe(true);
    expect(await count("ignored_folders", T2)).toBe(1);
  });

  it("every statement of a delete names the tenant and binds only tenant #1's ids", async () => {
    const { e, seen } = recordingEnv(env as Env);
    await deleteGallery(e, T1, GA);
    for (const s of seen) {
      expect(s.sql, s.sql).toMatch(/tenant_id/);
      expect(s.binds).toContain(T1);
    }
    expect(Math.max(...seen.map((s) => s.binds.length))).toBeLessThanOrEqual(4);
  });

  it("a blank tenant fails closed before any query", async () => {
    const { e, seen } = recordingEnv(env as Env);
    await expect(deleteGallery(e, "", GA)).rejects.toThrow();
    await expect(ignoredFolderIds(e, " ")).rejects.toThrow();
    await expect(isDeleting(e, "", "folder-a")).rejects.toThrow();
    expect(seen).toEqual([]);
    expect(await count("galleries", T1)).toBe(1);
  });
});
