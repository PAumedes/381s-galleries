import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { TENANT_1_ID } from "../../app/lib/constants";
import { createMockDrive } from "../../app/lib/server/drive-mock";
import { FOLDER_MIME } from "../../app/lib/server/drive-types";
import type { MockEntry } from "../../app/lib/server/fixtures";
import { resetMockDrive } from "../../app/lib/server/drive-factory";
import {
  flushR2,
  acquireLock,
  releaseLock,
} from "../../app/lib/server/sync-state";
import {
  runRecordedSync,
  runScheduledSync,
  runSync,
} from "../../app/lib/server/sync";
import { syncTenant } from "../../app/lib/server/sync-tenant";
import { warmPendingGalleries } from "../../app/lib/server/warm-after-sync";
import { saveCursor } from "../../app/lib/server/gallery-warm-cursor";
import { migrateDb, resetTables } from "../support/d1";
import { clearCache } from "../support/cache";

const T1 = TENANT_1_ID;
const e = { ...env, DRIVE_MODE: "mock", ALLOW_DEV_ADMIN: "1" } as Env;
const T = "2026-01-01T00:00:00.000Z";
const run = (s: string, ...b: unknown[]) =>
  env.DB.prepare(s)
    .bind(...b)
    .run();
const folder = (
  id: string,
  name: string,
  parentId: string | null,
): MockEntry => ({
  id,
  name,
  mimeType: FOLDER_MIME,
  modifiedTime: T,
  parentId,
});
const drive = () =>
  createMockDrive({
    rootId: "r",
    entries: [
      folder("r", "root", null),
      folder("f1", "One", "r"),
      folder("hr", "high-res", "f1"),
      {
        id: "i1",
        name: "IMG_1.jpg",
        mimeType: "image/jpeg",
        modifiedTime: T,
        parentId: "hr",
        width: 10,
        height: 10,
      },
    ],
  });

const BAD: [string, unknown][] = [
  ["undefined", undefined],
  ["null", null],
  ["empty", ""],
  ["blank", "  "],
  ["zero", 0],
  ["object", {}],
];

async function snapshot() {
  const q = async (s: string) =>
    JSON.stringify((await env.DB.prepare(s).all()).results);
  return [
    await q("SELECT * FROM settings ORDER BY tenant_id, key"),
    await q("SELECT * FROM galleries ORDER BY id"),
    await q("SELECT * FROM photos ORDER BY id"),
    JSON.stringify((await env.CACHE.list()).objects.map((o) => o.key).sort()),
  ].join("\n");
}

beforeAll(migrateDb);
beforeEach(async () => {
  resetMockDrive();
  await clearCache();
  await resetTables("photos", "galleries", "settings", "ignored_folders");
  await run(
    "INSERT INTO settings (tenant_id,key,value) VALUES (?1,'drive_root_id','r')",
    T1,
  );
  await env.CACHE.put("ghost/thumb", "x");
});

describe("T7.2d adversary: an invalid tenant id throws before ANY write", () => {
  const entries: [string, (t: never) => Promise<unknown>][] = [
    ["runSync", (t) => runSync(e, t, { drive: drive(), force: true })],
    [
      "runRecordedSync",
      (t) => runRecordedSync(e, t, { drive: drive(), force: true }),
    ],
    ["syncTenant", (t) => syncTenant(e, t, drive())],
    ["acquireLock", (t) => acquireLock(e, t, "x|y", new Date())],
    ["releaseLock", (t) => releaseLock(e, t, "x|y")],
    [
      "warmPendingGalleries",
      (t) =>
        warmPendingGalleries({ ...e, DRIVE_MODE: "google" } as Env, t, {
          subrequests: () => 0,
        } as never),
    ],
    ["saveCursor", (t) => saveCursor(e, t, "warm_cursor:g", "g", "done", "s")],
    // R2 is a write too: nothing may be deleted for a tenant that does not validate.
    ["flushR2", (t) => flushR2(e, t, () => {}, ["ghost"])],
  ];
  for (const [name, call] of entries)
    for (const [label, bad] of BAD)
      it(`${name}(${label}) rejects and leaves D1 and R2 untouched`, async () => {
        const before = await snapshot();
        await expect(call(bad as never)).rejects.toThrow();
        expect(await snapshot()).toBe(before);
      });

  it("runScheduledSync('') records nothing under any tenant", async () => {
    const before = await snapshot();
    await runScheduledSync(e, "", drive()).catch(() => null);
    expect(await snapshot()).toBe(before);
  });
});
