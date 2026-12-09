import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  galleryAction,
  listGalleries,
} from "../../app/lib/server/admin-galleries";
import { TENANT_1_ID } from "../../app/lib/constants";
import { migrateDb, resetTables } from "../support/d1";

/**
 * The delete intent runs deleteGallery(env, g.id) AFTER the scoped lookup, but
 * deleteGallery also touches tenant-level state (sync lock, tombstone, pending
 * R2 list) with tenant-less SQL, which lands in tenant #1 through the DEFAULT.
 */
const T1 = TENANT_1_ID;
const T2 = "00000000-0000-4000-8000-000000000002";
const e = { ...env, DRIVE_MODE: "mock", ALLOW_DEV_ADMIN: "1" } as Env;
const GA = "aaaaaaaa-0000-4000-8000-00000000000a";
const GB = "bbbbbbbb-0000-4000-8000-00000000000b";
const run = (sql: string, ...b: unknown[]) =>
  env.DB.prepare(sql)
    .bind(...b)
    .run();
const all = async (sql: string, ...b: unknown[]) =>
  (
    await env.DB.prepare(sql)
      .bind(...b)
      .all()
  ).results;

beforeAll(async () => {
  await migrateDb();
  await run("DROP INDEX IF EXISTS settings_key_idx");
  await run("DROP INDEX IF EXISTS rate_limits_key_idx");
  await run(
    "INSERT OR IGNORE INTO tenants (id, subdomain, name, timezone, locale) VALUES (?1, 'dos', 'Dos', 'UTC', 'es')",
    T2,
  );
});
beforeEach(async () => {
  await resetTables(
    "photos",
    "galleries",
    "clients",
    "ignored_folders",
    "settings",
  );
  for (const [t, g, f] of [
    [T1, GA, "folder-a"],
    [T2, GB, "folder-b"],
  ] as const)
    await run(
      "INSERT INTO galleries (id, drive_folder_id, slug, title, status, tenant_id) VALUES (?1, ?2, 'boda', 'Boda', 'published', ?3)",
      g,
      f,
      t,
    );
});

const del = (tenant: string, id: string) =>
  galleryAction(
    new Request(`http://localhost/admin/g/${id}`, {
      method: "POST",
      body: new URLSearchParams({ intent: "delete", slug: "boda" }),
    }),
    e,
    tenant,
    id,
  );

describe("T7.2b delete intent of tenant B must not use tenant A's state", () => {
  it("tenant A holding its sync lock does not make tenant B's delete 'busy'", async () => {
    await run(
      "INSERT INTO settings (tenant_id, key, value) VALUES (?1, 'sync_lock', '9999-01-01T00:00:00.000Z|a')",
      T1,
    );
    const res = await del(T2, GB).catch((x) => x as Response);
    // Success is a 303 redirect to /admin?deleted=1; "busy" is a returned failure.
    expect(res).toBeInstanceOf(Response);
    expect((res as Response).status).toBe(303);
  });

  it("the tombstone of B's deleting gallery belongs to tenant B (so B's list shows 'deleting')", async () => {
    // Force "continue": a pending R2 entry cannot be drained with 0 calls.
    const { deleteGallery } = await import(
      "../../app/lib/server/gallery-delete"
    );
    await run(
      "INSERT INTO photos (id, gallery_id, set_name, base_name, drive_highres_id, tenant_id) VALUES ('pb1', ?1, 'S', 'x', 'h', ?2)",
      GB,
      T2,
    );
    const out = await deleteGallery(e, GB, { r2CallsMax: 0 });
    expect(out).toBe("continue");
    const tomb = await all(
      "SELECT tenant_id FROM ignored_folders WHERE drive_folder_id = 'folder-b'",
    );
    expect(tomb).toEqual([{ tenant_id: T2 }]);
    const row = (await listGalleries(e, T2, "all" as never)).find(
      (r) => r.id === GB,
    );
    expect(row?.deleting).toBe(true);
  });
});
