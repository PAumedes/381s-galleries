import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { TENANT_1_ID } from "../../app/lib/constants";
import { setupAction, setupData } from "../../app/routes/admin.setup";
import { migrateDb, resetTables } from "../support/d1";

const T1 = TENANT_1_ID;
const T2 = "00000000-0000-4000-8000-000000000002";
const e = { ...env, DRIVE_MODE: "mock", ALLOW_DEV_ADMIN: "1" } as Env;
const BASE = "http://localhost";
const run = (s: string, ...b: unknown[]) =>
  env.DB.prepare(s)
    .bind(...b)
    .run();
const val = async (t: string, key: string) =>
  (
    await env.DB.prepare(
      "SELECT value FROM settings WHERE tenant_id = ?1 AND key = ?2",
    )
      .bind(t, key)
      .first<{ value: string }>()
  )?.value;

beforeAll(async () => {
  await migrateDb();
  await run("DROP INDEX IF EXISTS settings_key_idx"); // the T7.2z end state
  await run(
    "INSERT OR IGNORE INTO tenants (id, subdomain, name, timezone, locale) VALUES (?1, 'dos', 'Dos', 'UTC', 'es')",
    T2,
  );
});
beforeEach(async () => {
  await resetTables("photos", "galleries", "settings");
});

async function seedGallery(t: string, id: string, photos: number) {
  await run(
    "INSERT INTO galleries (id, drive_folder_id, slug, title, status, tenant_id) VALUES (?1, ?2, ?1, ?1, 'published', ?3)",
    id,
    `f-${id}`,
    t,
  );
  for (let i = 0; i < photos; i++)
    await run(
      "INSERT INTO photos (id, gallery_id, set_name, base_name, drive_highres_id, sort, tenant_id) VALUES (?1, ?2, '', ?3, ?4, ?5, ?6)",
      `${id}-p${i}`,
      id,
      `IMG_${i}`,
      `hr-${id}-${i}`,
      i,
      t,
    );
}

describe("T7.2d adversary: the setup page of tenant B", () => {
  it("cacheWarm counts B's photos only, not every tenant's (A's library size must not reach B)", async () => {
    await seedGallery(T1, "ga", 7);
    await seedGallery(T2, "gb", 1);
    const b = await setupData(new Request(`${BASE}/admin/setup`), e, T2);
    expect(b.cacheWarm.total).toBe(1);
  });

  it("the studio-name intent as B does not rewrite A's studio name", async () => {
    await run(
      "INSERT INTO settings (tenant_id, key, value) VALUES (?1, 'studio_name', 'Studio A')",
      T1,
    );
    const res = await setupAction(
      new Request(`${BASE}/admin/setup`, {
        method: "POST",
        headers: { Origin: BASE, "Sec-Fetch-Site": "same-origin" },
        body: new URLSearchParams({ intent: "studio", studioName: "Hijacked" }),
      }),
      e,
      T2,
    );
    expect(res.ok).toBe(true);
    expect(await val(T1, "studio_name")).toBe("Studio A");
  });

  it("the page data of B does not show A's studio name", async () => {
    await run(
      "INSERT INTO settings (tenant_id, key, value) VALUES (?1, 'studio_name', 'Studio A')",
      T1,
    );
    const b = await setupData(new Request(`${BASE}/admin/setup`), e, T2);
    expect(b.studioName).not.toBe("Studio A");
  });
  it("the logoReset intent as B does not delete A's logo settings", async () => {
    await run(
      'INSERT INTO settings (tenant_id, key, value) VALUES (?1, \'logo_on_light\', \'{"t":"png","v":1}\')',
      T1,
    );
    await setupAction(
      new Request(`${BASE}/admin/setup`, {
        method: "POST",
        headers: { Origin: BASE, "Sec-Fetch-Site": "same-origin" },
        body: new URLSearchParams({ intent: "logoReset" }),
      }),
      e,
      T2,
    );
    expect(await val(T1, "logo_on_light")).toBe('{"t":"png","v":1}');
  });
});
