import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { TENANT_1_ID as T1 } from "../app/lib/constants";
import {
  deleteGallery,
  ignoredFolderIds,
  ignoredFolders,
  isDeleting,
  reincludeByHandle,
  reincludeFolder,
  folderHandle,
} from "../app/lib/server/gallery-delete";
import { migrateDb, resetTables } from "./support/d1";
import { recordingEnv } from "./support/recording-db";

/**
 * T7.2j characterization (recorded BEFORE the conversion, tenant #1 alone):
 * every statement, bound parameter and R2 delete call of a gallery deletion
 * (full, and resumed after the call budget ran out) and of the tombstone
 * readers. The conversion may not change a single line of it.
 */
const G = "aaaaaaaa-0000-4000-8000-00000000000a";
const run = (sql: string, ...b: unknown[]) =>
  env.DB.prepare(sql)
    .bind(...b)
    .run();
const norm = (v: unknown): unknown => {
  if (v === T1) return "<tenant1>";
  if (typeof v !== "string") return v;
  return v
    .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "<time>")
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f-]{22}/g, "<uuid>");
};

beforeAll(migrateDb);
beforeEach(async () => {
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
  await run(
    "INSERT INTO galleries (tenant_id, id, drive_folder_id, slug, title, status) VALUES ('00000000-0000-4000-8000-000000000001', ?1, 'folder-a', 'boda', 'Boda', 'published')",
    G,
  );
  for (const p of ["p1", "p2"])
    await run(
      "INSERT INTO photos (tenant_id, id, gallery_id, base_name, drive_highres_id) VALUES ('00000000-0000-4000-8000-000000000001', ?1, ?2, 'IMG' || ?1, 'hr')",
      p,
      G,
    );
  await run(
    "INSERT INTO delivery_rounds (tenant_id, id, gallery_id, number) VALUES ('00000000-0000-4000-8000-000000000001', 'r1', ?1, 1)",
    G,
  );
  await run(
    "INSERT INTO photo_versions (tenant_id, photo_id, gallery_id, version, round_id, drive_highres_id) VALUES ('00000000-0000-4000-8000-000000000001', 'p1', ?1, 1, NULL, 'h'), ('00000000-0000-4000-8000-000000000001', 'p1', ?1, 2, 'r1', 'h2')",
    G,
  );
  await run(
    "INSERT INTO settings (tenant_id, key, value) VALUES ('00000000-0000-4000-8000-000000000001', 'r2_pending_deletes', '[\"old1\"]')",
  );
});

function recorded() {
  const { e, seen } = recordingEnv({ ...env } as Env);
  const r2: string[][] = [];
  const CACHE = new Proxy(env.CACHE, {
    get(t, p) {
      if (p === "delete")
        return async (k: string | string[]) => {
          r2.push(Array.isArray(k) ? k : [k]);
        };
      const v = (t as never)[p];
      return typeof v === "function"
        ? (v as (...a: unknown[]) => unknown).bind(t)
        : v;
    },
  });
  return { e: { ...e, CACHE } as Env, seen, r2 };
}

describe("T7.2j gallery deletion of tenant #1 (golden)", () => {
  it("full delete, resumed delete, readers and reinclude", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0.99);
    const { e, seen, r2 } = recorded();
    const out: unknown[] = [];
    out.push(await deleteGallery(e, T1, "no-such-gallery"));
    out.push(await deleteGallery(e, T1, G, { r2CallsMax: 1 }));
    out.push(await ignoredFolderIds(e, T1).then((s) => [...s]));
    out.push(await isDeleting(e, T1, "folder-a"));
    out.push(await ignoredFolders(e, T1));
    out.push(await deleteGallery(e, T1, G));
    out.push(await ignoredFolders(e, T1).then((l) => l.length));
    out.push(await isDeleting(e, T1, "folder-a"));
    out.push(await reincludeByHandle(e, T1, "nope"));
    out.push(await reincludeByHandle(e, T1, await folderHandle(e, "folder-a")));
    out.push(await reincludeFolder(e, T1, "folder-a"));
    const doc = {
      results: out,
      r2,
      sql: seen.map((s) => ({ sql: s.sql, binds: s.binds.map(norm) })),
    };
    await expect(JSON.stringify(doc, null, 2)).toMatchFileSnapshot(
      "./golden/gallery-delete-tenant1.txt",
    );
    vi.restoreAllMocks();
  });
});
