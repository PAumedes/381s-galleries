import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getDb, schema } from "../../app/db";
import { eq } from "drizzle-orm";
import { saveCover } from "../../app/lib/server/admin-galleries/actions/cover";
import { savePin } from "../../app/lib/server/admin-galleries/actions/pin";
import { TENANT_1_ID } from "../../app/lib/constants";
import { galleryAction } from "../../app/lib/server/admin-galleries";
import { migrateDb, resetTables } from "../support/d1";

/**
 * The existing isolation test cannot kill the mutants "drop the tenant filter
 * of the cover clear" and "of the pin removal": tenant A's cover/pin is already
 * null there, so a leaked write changes nothing. Here A has a cover and a pin.
 * (These pass on the branch; they fail on the mutants.)
 */
const T1 = TENANT_1_ID;
const T2 = "00000000-0000-4000-8000-000000000002";
const e = { ...env, DRIVE_MODE: "mock", ALLOW_DEV_ADMIN: "1" } as Env;
const GA = "aaaaaaaa-0000-4000-8000-00000000000a";
const t = ((k: string) => k) as never;
const run = (sql: string, ...b: unknown[]) =>
  env.DB.prepare(sql)
    .bind(...b)
    .run();
const fd = (f: Record<string, string>) => {
  const d = new FormData();
  for (const [k, v] of Object.entries(f)) d.set(k, v);
  return d;
};
beforeAll(async () => {
  await migrateDb();
  await run("DROP INDEX IF EXISTS settings_key_idx");
  await run(
    "INSERT OR IGNORE INTO tenants (id, subdomain, name, timezone, locale) VALUES (?1, 'dos', 'Dos', 'UTC', 'es')",
    T2,
  );
});
beforeEach(async () => {
  await resetTables("photos", "galleries", "clients", "settings");
  await run(
    "INSERT INTO galleries (id, drive_folder_id, slug, title, status, tenant_id, pin_hash) VALUES (?1, 'folder-a', 'boda', 'Boda', 'published', ?2, 'hash')",
    GA,
    T1,
  );
  await run(
    "INSERT INTO photos (id, gallery_id, set_name, base_name, drive_highres_id, tenant_id) VALUES ('pa1', ?1, 'S', 'x', 'h', ?2)",
    GA,
    T1,
  );
  await run("UPDATE galleries SET cover_photo_id = 'pa1' WHERE id = ?1", GA);
});
const gRow = async () =>
  (
    await getDb(env)
      .select()
      .from(schema.galleries)
      .where(eq(schema.galleries.id, GA))
  )[0]!;

describe("T7.2b mutant gaps", () => {
  it("cover clear as tenant B leaves tenant A's cover", async () => {
    await saveCover(e, T2, await gRow(), fd({ photoId: "" }), t);
    expect((await gRow()).coverPhotoId).toBe("pa1");
  });
  it("pin removal as tenant B leaves tenant A's pin", async () => {
    await savePin(e, T2, await gRow(), fd({ mode: "remove" }), t);
    expect((await gRow()).pinHash).toBe("hash");
  });
});

describe("T7.2b isDeleting is tenant-less", () => {
  it("a tombstone of tenant B for tenant A's folder does not freeze A's gallery", async () => {
    await run(
      "INSERT INTO ignored_folders (tenant_id, drive_folder_id, deleted_at) VALUES (?1, 'folder-a', '2026-01-01T00:00:00.000Z')",
      T2,
    );
    const r = await galleryAction(
      new Request("http://localhost/x", {
        method: "POST",
        body: new URLSearchParams({ intent: "design", palette: "oscuro" }),
      }),
      e,
      T1,
      GA,
    );
    expect(r).toMatchObject({ ok: true });
  });
});
