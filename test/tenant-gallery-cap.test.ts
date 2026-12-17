import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { TENANT_1_ID } from "../app/lib/constants";
import { es } from "../app/i18n/es";
import { createMockDrive } from "../app/lib/server/drive-mock";
import type { MockDrive } from "../app/lib/server/drive-mock";
import { resetMockDrive } from "../app/lib/server/drive-factory";
import { FOLDER_MIME } from "../app/lib/server/drive-types";
import type { MockEntry } from "../app/lib/server/fixtures";
import { galleryUsage } from "../app/lib/server/gallery-cap";
import { runRecordedSync } from "../app/lib/server/sync";
import { setupData } from "../app/routes/admin.setup";
import { migrateDb, resetTables } from "./support/d1";

/**
 * T7.7: the per-tenant gallery cap (`tenants.max_galleries`, NULL = none).
 * Sync skips the folders that would pass it, counts them in a note, never fails,
 * and the note clears when the owner raises the cap.
 */
const T1 = TENANT_1_ID;
const T2 = "00000000-0000-4000-8000-000000000002";
const e = {
  ...env,
  DRIVE_MODE: "mock",
  ALLOW_DEV_ADMIN: "1",
  TENANT_BASE_DOMAIN: "shots.ar",
} as Env;
const NOW = new Date("2026-03-01T12:00:00Z");
const T = "2026-01-01T00:00:00.000Z";
const NOTE = "sync_capped";

const run = (s: string, ...b: unknown[]) =>
  env.DB.prepare(s)
    .bind(...b)
    .run();
const all = async (s: string, ...b: unknown[]) =>
  (
    await env.DB.prepare(s)
      .bind(...b)
      .all()
  ).results;
const dir = (id: string, name: string, parentId: string | null): MockEntry => ({
  id,
  name,
  mimeType: FOLDER_MIME,
  modifiedTime: T,
  parentId,
});
const album = (rootId: string, fid: string): MockEntry[] => [
  dir(fid, `Name ${fid}`, rootId),
  dir(`hr-${fid}`, "high-res", fid),
  {
    id: `img-${fid}`,
    name: "IMG_1.jpg",
    mimeType: "image/jpeg",
    modifiedTime: T,
    parentId: `hr-${fid}`,
    width: 10,
    height: 10,
  },
];
const driveOf = (rootId: string, folders: string[]): MockDrive =>
  createMockDrive({
    rootId,
    entries: [
      dir(rootId, "root", null),
      ...folders.flatMap((f) => album(rootId, f)),
    ],
  });
const cap = (t: string, n: number | null) =>
  run("UPDATE tenants SET max_galleries = ?2 WHERE id = ?1", t, n);
const note = async (t: string) =>
  (
    (await all(
      "SELECT value FROM settings WHERE tenant_id = ?1 AND key = ?2",
      t,
      NOTE,
    )) as { value: string }[]
  )[0]?.value;
const folders = async (t: string) =>
  (
    (await all(
      "SELECT drive_folder_id AS f FROM galleries WHERE tenant_id = ?1 ORDER BY 1",
      t,
    )) as { f: string }[]
  ).map((r) => r.f);
const sync = (t: string, d: MockDrive, force = false) =>
  runRecordedSync(e, t, { drive: d, now: NOW, force });
const seedRoot = (t: string, r: string) =>
  run(
    "INSERT INTO settings (tenant_id, key, value) VALUES (?1, 'drive_root_id', ?2) ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value",
    t,
    r,
  );

beforeAll(async () => {
  await migrateDb();
  await run(
    "INSERT OR IGNORE INTO tenants (id, subdomain, name, timezone, locale) VALUES (?1, 'dos', 'Dos', 'UTC', 'es')",
    T2,
  );
});
beforeEach(async () => {
  resetMockDrive();
  await resetTables(
    "photos",
    "galleries",
    "clients",
    "ignored_folders",
    "settings",
  );
  await cap(T1, null);
  await cap(T2, null);
  await seedRoot(T1, "root-a");
  await seedRoot(T2, "root-b");
});

describe("T7.7 gallery cap in sync", () => {
  it("no cap: every folder becomes a gallery, no note", async () => {
    const r = await sync(T2, driveOf("root-b", ["f1", "f2", "f3"]));
    expect(r.galleries.created).toBe(3);
    expect(r.capped).toBeUndefined();
    expect(await note(T2)).toBeUndefined();
  });
  it("stops at the cap, counts the skipped folders and does not fail", async () => {
    await cap(T2, 2);
    const r = await sync(T2, driveOf("root-b", ["f1", "f2", "f3", "f4"]));
    expect(r.galleries.created).toBe(2);
    expect(r.capped).toBe(2);
    expect(await folders(T2)).toHaveLength(2);
    expect(await note(T2)).toBe("2");
  });
  it("a cap of 0 creates nothing; existing galleries are still updated", async () => {
    const d = driveOf("root-b", ["f1"]);
    await sync(T2, d);
    await cap(T2, 0);
    const r = await sync(T2, driveOf("root-b", ["f1", "f2"]), true);
    expect(await folders(T2)).toEqual(["f1"]);
    expect(r.capped).toBe(1);
  });
  it("one tenant's cap never limits another's and its sync", async () => {
    await cap(T2, 1);
    await sync(T2, driveOf("root-b", ["f1", "f2"]));
    const r = await sync(T1, driveOf("root-a", ["a1", "a2", "a3"]));
    expect(r.galleries.created).toBe(3);
    expect(await note(T1)).toBeUndefined();
  });
  it("galleries already there count: a tenant at its cap gets no new ones", async () => {
    await sync(T2, driveOf("root-b", ["f1", "f2"]));
    await cap(T2, 2);
    const r = await sync(T2, driveOf("root-b", ["f1", "f2", "f3"]), true);
    expect(r.capped).toBe(1);
    expect(await folders(T2)).toEqual(["f1", "f2"]);
  });
  it("raising the cap clears the note on the next run, even with nothing new in Drive", async () => {
    await cap(T2, 1);
    const d = driveOf("root-b", ["f1", "f2", "f3"]);
    await sync(T2, d);
    expect(await note(T2)).toBe("2");
    const same = await sync(T2, d);
    expect(same.skipped).toBe("unchanged"); // still capped: no rescan every minute
    await cap(T2, 10);
    const r = await sync(T2, d);
    expect(r.galleries.created).toBe(2);
    expect(await note(T2)).toBeUndefined();
    expect(await folders(T2)).toHaveLength(3);
  });
  it("while the cap stays reached a quiet run is skipped (no rescan every minute)", async () => {
    await cap(T2, 1);
    const d = driveOf("root-b", ["f1", "f2"]);
    await sync(T2, d);
    const quiet = await sync(T2, d);
    expect(quiet.skipped).toBe("unchanged");
    expect(await note(T2)).toBe("1");
  });
  it("lowering the cap below the galleries kept does not delete any", async () => {
    await sync(T2, driveOf("root-b", ["f1", "f2", "f3"]));
    await cap(T2, 1);
    await sync(T2, driveOf("root-b", ["f1", "f2", "f3", "f4"]), true);
    expect(await folders(T2)).toEqual(["f1", "f2", "f3"]);
  });
});

describe("T7.7 gallery cap shown to the tenant admin", () => {
  it("usage is count and cap, per tenant", async () => {
    await cap(T2, 5);
    await sync(T2, driveOf("root-b", ["f1", "f2"]));
    await sync(T1, driveOf("root-a", ["a1"]));
    expect(await galleryUsage(e, T2)).toEqual({ count: 2, max: 5 });
    expect(await galleryUsage(e, T1)).toEqual({ count: 1, max: null });
  });
  it("the setup page carries it plus the skipped count when blocked", async () => {
    await cap(T2, 1);
    await sync(T2, driveOf("root-b", ["f1", "f2", "f3"]));
    const d = await setupData(
      new Request("http://localhost:5173/admin/setup"),
      e,
      { id: T2, name: "Dos" },
    );
    expect(d.galleryUsage).toEqual({ count: 1, max: 1 });
    expect(d.capped).toBe(2);
    const free = await setupData(
      new Request("http://localhost:5173/admin/setup"),
      e,
      T1,
    );
    expect(free.galleryUsage.max).toBeNull();
    expect(free.capped).toBe(0);
  });
  it("the Spanish message names the limit", () => {
    expect(es["admin.cap.blocked.other"]).toContain("{max}");
    expect(es["admin.cap.usage"]).toContain("{count}");
  });
});
