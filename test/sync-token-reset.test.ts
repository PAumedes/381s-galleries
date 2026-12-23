import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { getDb, schema } from "../app/db";
import { TENANT_1_ID } from "../app/lib/constants";
import { saveVersioning } from "../app/lib/server/admin-galleries/actions/versioning";
import { createMockDrive } from "../app/lib/server/drive-mock";
import { FOLDER_MIME } from "../app/lib/server/drive-types";
import type { DriveClient } from "../app/lib/server/drive-types";
import type { MockEntry } from "../app/lib/server/fixtures";
import { reincludeFolder } from "../app/lib/server/gallery-delete";
import {
  getTenantSetting,
  putTenantSetting,
  SETTINGS_KEYS,
} from "../app/lib/server/settings";
import { runSync } from "../app/lib/server/sync";
import { resetChangesToken } from "../app/lib/server/sync-state";
import { setupAction } from "../app/routes/admin.setup";
import { migrateDb } from "./support/d1";

const e = { ...env, DRIVE_MODE: "mock", ALLOW_DEV_ADMIN: "1" } as Env;
const db = getDb(env);
const T0 = new Date("2026-03-01T12:00:00Z");
const after = (min: number) => new Date(T0.getTime() + min * 60_000);
const OLD = "1OldRootFolderIdAbcdef12345";
const NEW = "1NewRootFolderIdAbcdef12345";

const folder = (id: string, name: string, parentId: string | null) => ({
  id,
  name,
  mimeType: FOLDER_MIME,
  modifiedTime: "2026-01-01T00:00:00.000Z",
  parentId,
});
const album = (root: string, id: string): MockEntry[] => [
  folder(id, id, root),
  folder(`${id}-hr`, "high-res", id),
  {
    id: `${id}-a`,
    name: "A.jpg",
    mimeType: "image/jpeg",
    modifiedTime: "2026-01-01T00:00:00.000Z",
    parentId: `${id}-hr`,
    width: 2000,
    height: 1000,
    size: 1000,
  },
];
const newDrive = (): DriveClient => ({
  ...createMockDrive({
    rootId: OLD,
    entries: [
      folder(OLD, "old", null),
      ...album(OLD, "before"),
      folder(NEW, "new", null),
      ...album(NEW, "moved"),
    ],
  }),
  getMeta: async (id) => folder(id, "N", null),
});

/** Runs `action` once, while the first scan of `drive` is under way. */
function duringScan(drive: DriveClient, action: () => Promise<unknown>) {
  const list = drive.listChildrenMany.bind(drive);
  let done = false;
  drive.listChildrenMany = async (ids) => {
    if (!done) {
      done = true;
      await action();
    }
    return list(ids);
  };
}

/** An env that runs `action` once, just before the sync reads its changes token. */
function beforeTokenRead(action: () => Promise<unknown>): Env {
  let done = false;
  const wrap = (stmt: D1PreparedStatement): D1PreparedStatement =>
    new Proxy(stmt, {
      get(target, prop) {
        const value = Reflect.get(target, prop) as unknown;
        if (typeof value !== "function") return value;
        if (prop !== "raw" && prop !== "all") return value.bind(target);
        return async (...args: unknown[]) => {
          if (!done) {
            done = true;
            await action();
          }
          return value.apply(target, args) as unknown;
        };
      },
    });
  const DB = new Proxy(env.DB, {
    get(target, prop) {
      if (prop === "prepare")
        return (sql: string) => {
          const stmt = target.prepare(sql);
          return new Proxy(stmt, {
            get(s, p) {
              if (p === "bind")
                return (...params: unknown[]) =>
                  /^select/i.test(sql) &&
                  params.includes(SETTINGS_KEYS.driveChangesToken)
                    ? wrap(s.bind(...params))
                    : s.bind(...params);
              const v = Reflect.get(s, p) as unknown;
              return typeof v === "function" ? v.bind(s) : v;
            },
          });
        };
      const value = Reflect.get(target, prop) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return { ...e, DB };
}

const run = (drive: DriveClient, min: number, on: Env = e) =>
  runSync(on, TENANT_1_ID, { drive, now: after(min), budget: 200 });
const token = (tenantId = TENANT_1_ID) =>
  getTenantSetting(e, tenantId, SETTINGS_KEYS.driveChangesToken);
const titles = async () =>
  (await db.select().from(schema.galleries)).map((g) => g.title).sort();
const changeRoot = (drive: DriveClient) => () =>
  setupAction(
    new Request("http://localhost/admin/setup", {
      method: "POST",
      body: new URLSearchParams({ intent: "root", folder: NEW, confirm: "1" }),
    }),
    e,
    TENANT_1_ID,
    drive,
  );

beforeAll(migrateDb);
beforeEach(async () => {
  await db.delete(schema.galleries);
  await db.delete(schema.ignoredFolders);
  await db.delete(schema.settings);
  await putTenantSetting(e, TENANT_1_ID, SETTINGS_KEYS.driveRootId, OLD);
});

describe("a token reset while a sync is running survives that sync", () => {
  it("root folder changed during the scan: the next sync reads the new root", async () => {
    const drive = newDrive();
    duringScan(drive, changeRoot(drive));
    await run(drive, 0);
    expect(await token()).toBeUndefined();
    await run(drive, 15);
    expect(await titles()).toContain("moved");
  });

  it("root folder changed after the sync read the old root, before it read the token", async () => {
    const drive = newDrive();
    await run(drive, 0);
    await putTenantSetting(e, TENANT_1_ID, SETTINGS_KEYS.syncConflicts, "1");
    await run(drive, 15, beforeTokenRead(changeRoot(drive)));
    await run(drive, 30);
    expect(await titles()).toContain("moved");
  });

  it("re-include during the scan: the next sync re-creates the gallery", async () => {
    const drive = newDrive();
    await db.insert(schema.ignoredFolders).values({
      tenantId: TENANT_1_ID,
      driveFolderId: "before",
      deletedAt: T0.toISOString(),
    });
    duringScan(drive, () => reincludeFolder(e, TENANT_1_ID, "before"));
    await run(drive, 0);
    expect(await titles()).toEqual([]);
    await run(drive, 15);
    expect(await titles()).toEqual(["before"]);
  });

  it("versions switched while a sync with a stored token runs", async () => {
    const drive = newDrive();
    await run(drive, 0);
    const [g] = await db
      .select()
      .from(schema.galleries)
      .where(eq(schema.galleries.title, "before"));
    duringScan(drive, () => {
      const f = new FormData();
      f.set("versioning", "1");
      return saveVersioning(e, TENANT_1_ID, g, f, ((k: string) => k) as never);
    });
    await runSync(e, TENANT_1_ID, { drive, now: after(15), force: true });
    expect(await token()).toBeUndefined();
  });

  it("only the running sync loses its token: the next one stores it and is quiet again", async () => {
    const drive = newDrive();
    duringScan(drive, () => resetChangesToken(e, TENANT_1_ID));
    await run(drive, 0);
    expect(await token()).toBeUndefined();
    await run(drive, 15);
    expect(await token()).toBeDefined();
    expect((await run(drive, 30)).skipped).toBe("unchanged");
  });

  it("two resets during two runs are told apart", async () => {
    const first = newDrive();
    duringScan(first, () => resetChangesToken(e, TENANT_1_ID));
    await run(first, 0);
    const second = newDrive();
    duringScan(second, () => resetChangesToken(e, TENANT_1_ID));
    await run(second, 15);
    expect(await token()).toBeUndefined();
  });

  it("another tenant's reset does not cost this tenant its token", async () => {
    await env.DB.prepare(
      "INSERT OR IGNORE INTO tenants (id, subdomain, name, timezone, locale, created_at) VALUES ('t-other', 'other', 'Other', 'America/Argentina/Buenos_Aires', 'es', '2026-01-01T00:00:00.000Z')",
    ).run();
    const drive = newDrive();
    duringScan(drive, () => resetChangesToken(e, "t-other"));
    await run(drive, 0);
    expect(await token()).toBeDefined();
  });
});
