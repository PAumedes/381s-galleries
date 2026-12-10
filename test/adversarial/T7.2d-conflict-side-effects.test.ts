import { env } from "cloudflare:workers";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { TENANT_1_ID } from "../../app/lib/constants";
import { createMockDrive } from "../../app/lib/server/drive-mock";
import { FOLDER_MIME } from "../../app/lib/server/drive-types";
import type { MockEntry } from "../../app/lib/server/fixtures";
import { resetMockDrive } from "../../app/lib/server/drive-factory";
import { runScheduledSync, runSync } from "../../app/lib/server/sync";
import { migrateDb, resetTables } from "../support/d1";

const T1 = TENANT_1_ID;
const T2 = "00000000-0000-4000-8000-000000000002";
const e = { ...env, DRIVE_MODE: "mock", ALLOW_DEV_ADMIN: "1" } as Env;
const NOW = new Date("2026-03-01T12:00:00Z");
const T = "2026-01-01T00:00:00.000Z";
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
const img = (id: string, parentId: string): MockEntry => ({
  id,
  name: "IMG_1.jpg",
  mimeType: "image/jpeg",
  modifiedTime: T,
  parentId,
  width: 10,
  height: 10,
});
const album = (rootId: string, fid: string, name: string): MockEntry[] => [
  dir(fid, name, rootId),
  dir(`hr-${fid}`, "high-res", fid),
  img(`img-${fid}`, `hr-${fid}`),
];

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
  resetMockDrive();
  await resetTables(
    "photos",
    "galleries",
    "clients",
    "ignored_folders",
    "settings",
  );
  await run(
    "INSERT INTO settings (tenant_id,key,value) VALUES (?1,'drive_root_id','ra')",
    T1,
  );
  await run(
    "INSERT INTO settings (tenant_id,key,value) VALUES (?1,'drive_root_id','rb')",
    T2,
  );
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

const driveA = () =>
  createMockDrive({
    rootId: "ra",
    entries: [dir("ra", "root", null), ...album("ra", "f-a-owned", "Wedding")],
  });
// B lists A's folder FIRST (name "Wedding"), then its own folder of the same name.
const driveB = () =>
  createMockDrive({
    rootId: "rb",
    entries: [
      dir("rb", "root", null),
      ...album("rb", "f-a-owned", "Wedding"),
      ...album("rb", "f-mine", "Wedding"),
    ],
  });

describe("T7.2d adversary: side effects of a folder conflict", () => {
  it("a skipped (conflicting) album does not keep its slug reserved: B's own 'Wedding' gets 'wedding', not 'wedding-2'", async () => {
    await runSync(e, T1, { drive: driveA(), now: NOW });
    await runSync(e, T2, { drive: driveB(), now: NOW });
    const rows = (await all(
      "SELECT drive_folder_id, slug FROM galleries WHERE tenant_id = ?1",
      T2,
    )) as { drive_folder_id: string; slug: string }[];
    expect(rows).toEqual([{ drive_folder_id: "f-mine", slug: "wedding" }]);
  });

  it("the conflict stays visible: the next (unchanged) scheduled run does not erase the note while the album is still skipped", async () => {
    await runSync(e, T1, { drive: driveA(), now: NOW });
    const d = driveB();
    await runScheduledSync(e, T2, d);
    const note = async () =>
      (await all(
        "SELECT value FROM settings WHERE tenant_id = ?1 AND key = 'sync_last_error'",
        T2,
      )) as { value: string }[];
    expect(await note()).toHaveLength(1);
    await runScheduledSync(e, T2, d); // changes token unchanged: skipped as "unchanged"
    expect(await note()).toHaveLength(1);
  });

  it("an album skipped for a conflict is picked up by the next scheduled run once A's gallery is gone (no Drive change needed)", async () => {
    await runSync(e, T1, { drive: driveA(), now: NOW });
    const d = driveB();
    await runScheduledSync(e, T2, d);
    await run("DELETE FROM photos WHERE tenant_id = ?1", T1);
    await run("DELETE FROM galleries WHERE tenant_id = ?1", T1);
    await runScheduledSync(e, T2, d);
    const folders = (
      (await all(
        "SELECT drive_folder_id AS f FROM galleries WHERE tenant_id = ?1",
        T2,
      )) as { f: string }[]
    )
      .map((r) => r.f)
      .sort();
    expect(folders).toEqual(["f-a-owned", "f-mine"]);
  });
});
