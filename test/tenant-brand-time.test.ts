import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getDb, schema } from "../app/db";
import { TENANT_1_ID } from "../app/lib/constants";
import { galleryAction } from "../app/lib/server/admin-galleries";
import { activityCsv } from "../app/lib/server/admin-activity";
import { putTenantSetting, SETTINGS_KEYS } from "../app/lib/server/settings";
import { csvResponse } from "../app/routes/admin.g.$id.activity-csv";
import { editData } from "../app/routes/admin.g.$id";
import { migrateDb, resetTables } from "./support/d1";

/** T7.7: the admin shows, saves and exports dates in the TENANT's timezone. */
const T2 = "00000000-0000-4000-8000-000000000002";
const e = { ...env, DRIVE_MODE: "mock", ALLOW_DEV_ADMIN: "1" } as Env;
const B = {
  id: T2,
  subdomain: "dos",
  name: "Dos",
  timezone: "America/Montevideo",
};
const A = {
  id: TENANT_1_ID,
  subdomain: "studio",
  name: "381 Studios",
  timezone: "America/Argentina/Buenos_Aires",
};
const GB = "00000000-0000-4000-8000-0000000000b1";
const GA = "00000000-0000-4000-8000-0000000000a1";
const local = (p: string) => new Request(`http://localhost:5173${p}`);

beforeAll(migrateDb);
beforeEach(async () => {
  await resetTables("downloads", "visitors", "photos", "galleries", "settings");
  await env.DB.prepare(
    "INSERT OR IGNORE INTO tenants (id, subdomain, name, timezone, locale) VALUES (?1, 'dos', 'Dos', 'America/Montevideo', 'es')",
  )
    .bind(T2)
    .run();
  const db = getDb(env);
  for (const [t, id, f] of [
    [T2, GB, "fB"],
    [TENANT_1_ID, GA, "fA"],
  ] as const)
    await db.insert(schema.galleries).values({
      tenantId: t,
      id,
      driveFolderId: f,
      slug: "boda",
      title: "Boda",
      status: "published",
      expiresAt: "2026-06-01T15:00:00Z",
    });
  await env.DB.prepare(
    "INSERT INTO downloads (tenant_id, id, gallery_id, photo_id, visitor_id, variant, kind, created_at) VALUES (?1, 'dl-b', ?2, NULL, NULL, 'web', 'bulk', '2026-06-01T15:00:00Z')",
  )
    .bind(T2, GB)
    .run();
});

const details = (extra: Record<string, string>) => ({
  intent: "details",
  title: "Boda",
  slug: "boda",
  clientName: "",
  eventDate: "",
  expiresDate: "",
  expiresTime: "",
  ...extra,
});
const post = (id: string, f: Record<string, string>) =>
  new Request(`http://localhost/admin/g/${id}`, {
    method: "POST",
    body: new URLSearchParams(f),
  });

describe("T7.7 timezone in the admin", () => {
  it("the edit form shows the expiry in the tenant's zone (B = Montevideo UTC-3, #1 = Buenos Aires)", async () => {
    expect(
      (await editData(local("/admin/g/x"), e, GB, B)).gallery.expires,
    ).toEqual({
      date: "2026-06-01",
      time: "12:00",
    });
    expect(
      (await editData(local("/admin/g/x"), e, GA, A)).gallery.expires,
    ).toEqual({
      date: "2026-06-01",
      time: "12:00",
    });
  });
  it("a tenant timezone setting moves it", async () => {
    await putTenantSetting(
      e,
      T2,
      SETTINGS_KEYS.studioTimezone,
      "Europe/Madrid",
    );
    expect(
      (await editData(local("/admin/g/x"), e, GB, B)).gallery.expires,
    ).toEqual({
      date: "2026-06-01",
      time: "17:00",
    });
  });
  it("saving a date reads it in the tenant's zone", async () => {
    await putTenantSetting(e, T2, SETTINGS_KEYS.studioTimezone, "Asia/Tokyo");
    const r = await galleryAction(
      post(GB, details({ expiresDate: "2026-07-01", expiresTime: "10:00" })),
      e,
      B,
      GB,
    );
    expect(r.ok).toBe(true);
    const [g] = await getDb(env).select().from(schema.galleries);
    const row = (await env.DB.prepare(
      "SELECT expires_at FROM galleries WHERE id = ?1",
    )
      .bind(GB)
      .first<{ expires_at: string }>())!;
    expect(row.expires_at).toBe("2026-07-01T01:00:00Z");
    expect(g).toBeTruthy();
  });
  it("tenant #1 saves in Buenos Aires as before", async () => {
    const r = await galleryAction(
      post(GA, details({ expiresDate: "2026-07-01", expiresTime: "10:00" })),
      e,
      A,
      GA,
    );
    expect(r.ok).toBe(true);
    const row = (await env.DB.prepare(
      "SELECT expires_at FROM galleries WHERE id = ?1",
    )
      .bind(GA)
      .first<{ expires_at: string }>())!;
    expect(row.expires_at).toBe("2026-07-01T13:00:00Z");
  });
  it("the CSV export writes local times in the tenant's zone and names it in the header", async () => {
    const csv = await (await activityCsv(
      e,
      T2,
      GB,
      "es",
      "America/Montevideo",
    ))!.text();
    const [head, row] = csv.replace("\ufeff", "").split("\r\n");
    expect(head.split(",")[1]).toBe("Fecha (America/Montevideo)");
    expect(row.split(",")[1]).toBe("2026-06-01 12:00:00");
  });
  it("the CSV header of the Buenos Aires zone keeps its '(AR)' label", async () => {
    const csv = await (await activityCsv(
      e,
      T2,
      GB,
      "es",
      "America/Argentina/Buenos_Aires",
    ))!.text();
    expect(csv.replace("\ufeff", "").split(",")[1]).toBe("Fecha (AR)");
  });
  it("the CSV route takes the zone from the tenant brand", async () => {
    await putTenantSetting(e, T2, SETTINGS_KEYS.studioTimezone, "UTC");
    const res = await csvResponse(local("/admin/g/x/activity.csv"), e, GB, B);
    const row = (await res.text()).replace("\ufeff", "").split("\r\n")[1];
    expect(row.split(",")[1]).toBe("2026-06-01 15:00:00");
  });
});
