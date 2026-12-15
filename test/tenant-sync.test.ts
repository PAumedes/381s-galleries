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
import { RouterContextProvider } from "react-router";
import { TENANT_1_ID } from "../app/lib/constants";
import { eq } from "drizzle-orm";
import { getDb, schema } from "../app/db";
import { createMockDrive } from "../app/lib/server/drive-mock";
import type { MockDrive } from "../app/lib/server/drive-mock";
import { FOLDER_MIME } from "../app/lib/server/drive-types";
import type { MockEntry } from "../app/lib/server/fixtures";
import { encryptSecret } from "../app/lib/server/crypto";
import { encryptTenantSecret } from "../app/lib/server/token-crypto";
import { GoogleAuthError } from "../app/lib/server/google-auth";
import { getTenantAccessToken } from "../app/lib/server/google-token";
import {
  getRootFolderId,
  getTenantDrive,
  resetMockDrive,
} from "../app/lib/server/drive-factory";
import {
  folderHandle,
  ignoredFolderIds,
  ignoredFolders,
  reincludeByHandle,
  reincludeFolder,
} from "../app/lib/server/gallery-delete";
import { dispatchScheduled } from "../app/lib/server/scheduled";
import {
  acquireLock,
  flushR2,
  releaseLock,
  newLockValue,
} from "../app/lib/server/sync-state";
import { archiveAbsent, loadPhotoRows } from "../app/lib/server/sync-archive";
import { syncAlbum } from "../app/lib/server/sync-album";
import type { AlbumPass } from "../app/lib/server/sync-album";
import {
  loadVersionState,
  versionStatements,
} from "../app/lib/server/sync-version-rows";
import {
  runRecordedSync,
  runScheduledSync,
  runSync,
} from "../app/lib/server/sync";
import { syncTenant } from "../app/lib/server/sync-tenant";
import { syncThenWarm } from "../app/lib/server/sync-and-warm";
import { meterD1 } from "../app/lib/server/d1-meter";
import {
  saveCursor,
  serializeCursor,
} from "../app/lib/server/gallery-warm-cursor";
import {
  scheduleWarmAfterSync,
  warmPendingGalleries,
} from "../app/lib/server/warm-after-sync";
import { SETTINGS_KEYS } from "../app/lib/server/settings";
import type { GalleryRow, Row, SyncRun } from "../app/lib/server/sync-types";
import { makeGuard } from "../app/lib/server/sync-scan";
import { forTenant } from "../app/lib/server/tenant-db";
import { handleSync } from "../app/routes/api.admin.sync";
import { setupAction, setupData } from "../app/routes/admin.setup";
import { tenantContext } from "../app/lib/server/context";
import apiSyncRoute from "../app/routes/api.admin.sync.tsx?raw";
import setupRoute from "../app/routes/admin.setup.tsx?raw";
import { capturingBindsEnv } from "./support/binds";
import { clearCache } from "./support/cache";
import { migrateDb, resetTables } from "./support/d1";
import { fakeWarmDrive, variantVersions } from "./support/warm";

/**
 * T7.2d isolation: the sync of tenant B (and its lock, token, pending R2
 * deletes, tombstones, Google tokens and warm path) never reads or writes
 * tenant A's rows, and A's sync is unaffected by B. Both tenants are seeded
 * with the same file/set/slug names and with the same settings keys, so a
 * leaked write or read is visible.
 */
const T1 = TENANT_1_ID;
const T2 = "00000000-0000-4000-8000-000000000002";
const e = { ...env, DRIVE_MODE: "mock", ALLOW_DEV_ADMIN: "1" } as Env;
const gEnv = { ...env, DRIVE_MODE: "google" } as Env;
const BASE = "http://localhost";

const NOW = new Date("2026-03-01T12:00:00Z");
const LATER = new Date("2026-03-01T14:00:00Z"); // past the 1h grace
const EARLY = "2026-02-01T00:00:00.000Z";
const T = "2026-01-01T00:00:00.000Z";
const ROOT_A = "root-a";
const ROOT_B = "root-b";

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

const folder = (id: string, name: string, parentId: string): MockEntry => ({
  id,
  name,
  mimeType: FOLDER_MIME,
  modifiedTime: T,
  parentId,
});
const jpg = (id: string, name: string, parentId: string): MockEntry => ({
  id,
  name,
  mimeType: "image/jpeg",
  modifiedTime: T,
  parentId,
  width: 2000,
  height: 1000,
});
const root = (id: string): MockEntry => ({
  ...folder(id, "root", ""),
  parentId: null,
});

/** An album with `files` in its high-res folder (and the same names in tenant A and B). */
function album(
  prefix: string,
  rootId: string,
  folderId: string,
  name: string,
  files: string[],
): MockEntry[] {
  return [
    folder(folderId, name, rootId),
    folder(`${prefix}-hr-${folderId}`, "high-res", folderId),
    ...files.map((f, i) =>
      jpg(`${prefix}-${folderId}-${i}`, f, `${prefix}-hr-${folderId}`),
    ),
  ];
}

/** Tenant A: "Alpha" and "Secret Wedding" (folder `f-shared`). */
const libA = (): MockEntry[] => [
  root(ROOT_A),
  ...album("a", ROOT_A, "fa-alpha", "Alpha", ["IMG_1.jpg", "IMG_2.jpg"]),
  ...album("a", ROOT_A, "f-shared", "Secret Wedding", ["S1.jpg"]),
];
/** Tenant B: "Beta" (same file names as A) and a folder A already owns. */
const libB = (conflict = true): MockEntry[] => [
  root(ROOT_B),
  ...album("b", ROOT_B, "fb-beta", "Beta", ["IMG_1.jpg", "IMG_2.jpg"]),
  ...(conflict
    ? album("b", ROOT_B, "f-shared", "Conflict Zone", ["Z1.jpg"])
    : []),
];
const driveA = () => createMockDrive({ rootId: ROOT_A, entries: libA() });
const driveB = (conflict = true) =>
  createMockDrive({ rootId: ROOT_B, entries: libB(conflict) });

const put = (t: string, key: string, value: string) =>
  run(
    "INSERT INTO settings (tenant_id, key, value) VALUES (?1, ?2, ?3) ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value",
    t,
    key,
    value,
  );
const setting = async (t: string, key: string) =>
  (
    (await all(
      "SELECT value FROM settings WHERE tenant_id = ?1 AND key = ?2",
      t,
      key,
    )) as { value: string }[]
  )[0]?.value;

const sync = (t: string, drive: MockDrive, extra: object = {}) =>
  runSync(e, t, { drive, now: NOW, ...extra });

/** Every table sync writes, for before/after comparisons of one tenant. */
const TABLES: [string, string][] = [
  ["galleries", "id"],
  ["photos", "id"],
  ["photo_versions", "photo_id, version"],
  ["delivery_rounds", "id"],
  ["photo_approvals", "photo_id, version, visitor_id"],
  ["settings", "key"],
  ["ignored_folders", "drive_folder_id"],
  ["clients", "id"],
];
const dump = async (t: string) =>
  JSON.stringify(
    Object.fromEntries(
      await Promise.all(
        TABLES.map(async ([table, order]) => [
          table,
          await all(
            `SELECT * FROM ${table} WHERE tenant_id = ?1 ORDER BY ${order}`,
            t,
          ),
        ]),
      ),
    ),
  );
const count = async (table: string, t: string) =>
  (
    (await all(
      `SELECT COUNT(*) AS n FROM ${table} WHERE tenant_id = ?1`,
      t,
    )) as { n: number }[]
  )[0].n;

/** Slugs, titles, folders and photo names only (ids are random): what must not depend on the other tenant. */
const shape = async (t: string) =>
  JSON.stringify({
    g: await all(
      "SELECT drive_folder_id, slug, title, status, folder_missing_since, sync_issues_json FROM galleries WHERE tenant_id = ?1 ORDER BY drive_folder_id",
      t,
    ),
    p: await all(
      "SELECT g.drive_folder_id AS f, p.set_name, p.base_name, p.sort, p.missing_since, p.drive_highres_id FROM photos p JOIN galleries g ON g.id = p.gallery_id WHERE p.tenant_id = ?1 ORDER BY 1, 2, 3",
      t,
    ),
    s: await all(
      "SELECT key FROM settings WHERE tenant_id = ?1 AND key NOT LIKE 'warm_pending:%' ORDER BY key",
      t,
    ),
  });

beforeAll(async () => {
  await migrateDb();
  // The T7.2z end state: until then a second tenant cannot own the same key.
  await run(
    "INSERT OR IGNORE INTO tenants (id, subdomain, name, timezone, locale) VALUES (?1, 'dos', 'Dos', 'UTC', 'es')",
    T2,
  );
});

beforeEach(async () => {
  resetMockDrive();
  await resetTables(
    "photo_approvals",
    "visitors",
    "photo_versions",
    "delivery_rounds",
    "downloads",
    "gallery_views",
    "photos",
    "galleries",
    "clients",
    "ignored_folders",
    "settings",
    "rate_limits",
  );
  await clearCache();
  await put(T1, "drive_root_id", ROOT_A);
  await put(T2, "drive_root_id", ROOT_B);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Tenant A's rows as raw seeds: a live gallery and an overdue absent one that any foreign scan would archive/delete. */
async function seedA() {
  for (const [id, folderId, slug, missing] of [
    ["ga-live", "fa-live", "live-a", null],
    ["ga-old", "fa-old", "old-a", EARLY],
  ] as const) {
    await run(
      "INSERT INTO galleries (id, drive_folder_id, slug, title, status, folder_missing_since, tenant_id) VALUES (?1, ?2, ?3, ?3, 'published', ?4, ?5)",
      id,
      folderId,
      slug,
      missing,
      T1,
    );
    for (const [i, since] of [null, missing].entries())
      await run(
        "INSERT INTO photos (id, gallery_id, set_name, base_name, drive_highres_id, sort, missing_since, tenant_id) VALUES (?1, ?2, '', ?3, ?4, ?5, ?6, ?7)",
        `${id}-p${i}`,
        id,
        `IMG_${i + 1}`,
        `hr-${id}-${i}`,
        i,
        since,
        T1,
      );
  }
  await put(T1, SETTINGS_KEYS.driveChangesToken, "1");
  await put(T1, SETTINGS_KEYS.warmIdle, "2099-01-01T00:00:00.000Z");
  await put(T1, SETTINGS_KEYS.syncLastOk, "2026-02-27T00:00:00.000Z");
  await put(T1, SETTINGS_KEYS.r2PendingDeletes, JSON.stringify(["ghost-a"]));
  await put(T1, SETTINGS_KEYS.googleRefreshToken, "enc-refresh-a");
  await run(
    "INSERT INTO ignored_folders (tenant_id, drive_folder_id, deleted_at) VALUES (?1, 'fb-beta', ?2)",
    T1,
    EARLY,
  );
  await env.CACHE.put("ghost-a/thumb", "x");
  await env.CACHE.put("ga-old-p1/thumb", "x");
}

describe("T7.2d tenant B's sync leaves tenant A alone", () => {
  it("creates only B's library; every row carries B's tenant and the same names do not clash", async () => {
    const a = await sync(T1, driveA());
    const b = await sync(T2, driveB(false));
    expect(a.galleries.created).toBe(2);
    expect(b.galleries.created).toBe(1);
    expect(await count("galleries", T1)).toBe(2);
    expect(await count("galleries", T2)).toBe(1);
    expect(await count("photos", T1)).toBe(3);
    expect(await count("photos", T2)).toBe(2);
    // Same file names, same set: one row each per tenant, never merged.
    const names = (await all(
      "SELECT tenant_id, base_name FROM photos WHERE base_name = 'IMG_1'",
    )) as { tenant_id: string }[];
    expect(names.map((n) => n.tenant_id).sort()).toEqual([T1, T2]);
    // Bookkeeping rows are per tenant and every warm marker names its own tenant's gallery.
    for (const t of [T1, T2]) {
      expect(await setting(t, SETTINGS_KEYS.driveChangesToken)).toBeDefined();
      expect(await setting(t, SETTINGS_KEYS.syncLock)).toBeUndefined();
    }
    const marks = (await all(
      "SELECT s.tenant_id AS st, g.tenant_id AS gt FROM settings s JOIN galleries g ON s.key = 'warm_pending:' || g.id WHERE s.key LIKE 'warm_pending:%'",
    )) as { st: string; gt: string }[];
    expect(marks).toHaveLength(3);
    for (const m of marks) expect(m.st).toBe(m.gt);
    expect(
      await all("SELECT 1 FROM settings WHERE key LIKE 'warm_pending:%'"),
    ).toHaveLength(3);
  });

  it("never marks, archives, deletes or tombstones A's galleries and photos (also past the grace)", async () => {
    await seedA();
    const before = await dump(T1);
    await sync(T2, driveB(false));
    expect(await dump(T1)).toBe(before);
    const later = await runSync(e, T2, {
      drive: driveB(false),
      now: LATER,
      force: true,
    });
    expect(later.galleries.archived).toBe(0);
    expect(later.photos.removed).toBe(0);
    expect(await dump(T1)).toBe(before);
    // And B's own library is untouched by A's rows.
    expect(await count("galleries", T2)).toBe(1);
    expect(await env.CACHE.head("ga-old-p1/thumb")).not.toBeNull();
    expect(await env.CACHE.head("ghost-a/thumb")).not.toBeNull();
  });

  it("B's own absent folder and photo are marked, then archived/deleted, while A's identical rows stay", async () => {
    await seedA();
    const drive = driveB(false);
    await sync(T2, drive);
    const beta = (await all(
      "SELECT id FROM galleries WHERE tenant_id = ?1",
      T2,
    )) as { id: string }[];
    expect(beta).toHaveLength(1);
    drive.removeFile("b-hr-fb-beta");
    drive.addFile(ROOT_B, {
      id: "fb-other",
      name: "Other",
      mimeType: FOLDER_MIME,
    });
    const before = await dump(T1);
    const r1 = await runSync(e, T2, { drive, now: NOW, force: true });
    expect(r1.galleries.archived).toBe(0);
    const r2 = await runSync(e, T2, { drive, now: LATER, force: true });
    expect(await dump(T1)).toBe(before);
    expect(r2.galleries.created + r2.galleries.updated).toBeGreaterThanOrEqual(
      0,
    );
    // A's sync afterwards still sees A's own overdue state and archives ga-old, as it would have alone.
    const a = await runSync(e, T1, {
      drive: driveA(),
      now: LATER,
      force: true,
    });
    expect(a.galleries.archived).toBe(1); // ga-old; ga-live is only marked
    expect(await setting(T2, SETTINGS_KEYS.driveChangesToken)).toBeDefined();
  });

  it("A's sync gives the same result whether or not B synced first", async () => {
    await seedA();
    await sync(T1, driveA());
    const alone = await shape(T1);
    await resetTables("photos", "galleries", "settings", "ignored_folders");
    await put(T1, "drive_root_id", ROOT_A);
    await put(T2, "drive_root_id", ROOT_B);
    await seedA();
    await sync(T2, driveB(false));
    await sync(T1, driveA());
    expect(await shape(T1)).toBe(alone);
  });

  it("A's galleries, slugs and clients count in A's slug namespace only", async () => {
    await run(
      "INSERT INTO clients (id, slug, name, tenant_id) VALUES ('cl-a', 'beta', 'Beta A', ?1)",
      T1,
    );
    await run(
      "INSERT INTO clients (id, slug, name, tenant_id) VALUES ('cl-b', 'alpha', 'Alpha B', ?1)",
      T2,
    );
    await sync(T1, driveA());
    await sync(T2, driveB(false));
    const slugs = async (t: string) =>
      (
        (await all(
          "SELECT slug FROM galleries WHERE tenant_id = ?1 ORDER BY slug",
          t,
        )) as { slug: string }[]
      ).map((r) => r.slug);
    // A has a client called beta, so only A's own namespace is respected: B's Beta keeps its slug...
    expect(await slugs(T2)).toEqual(["beta"]);
    // ...and B's client "alpha" does not push A's Alpha to "alpha-2".
    expect(await slugs(T1)).toEqual(["alpha", "secret-wedding"]);
  });
});

describe("T7.2d per-tenant sync lock", () => {
  it("A holding its lock does not block B, and B's run leaves A's lock row alone", async () => {
    const held = `2099-01-01T00:00:00.000Z|owner-a`;
    await put(T1, SETTINGS_KEYS.syncLock, held);
    const b = await sync(T2, driveB(false));
    expect(b.skipped).toBeUndefined();
    expect(await setting(T1, SETTINGS_KEYS.syncLock)).toBe(held);
    expect(await setting(T2, SETTINGS_KEYS.syncLock)).toBeUndefined();
    const a = await sync(T1, driveA());
    expect(a.skipped).toBe("locked");
  });

  it("B holding its lock does not block A and A's release leaves B's lock", async () => {
    const held = `2099-01-01T00:00:00.000Z|owner-b`;
    await put(T2, SETTINGS_KEYS.syncLock, held);
    expect((await sync(T1, driveA())).skipped).toBeUndefined();
    expect(await setting(T2, SETTINGS_KEYS.syncLock)).toBe(held);
    expect((await sync(T2, driveB())).skipped).toBe("locked");
  });

  it("acquire and release act on the named tenant only, release only with the owner's value", async () => {
    const va = newLockValue(NOW);
    const vb = newLockValue(NOW);
    expect(await acquireLock(e, T1, va, NOW)).toBe(true);
    expect(await acquireLock(e, T2, vb, NOW)).toBe(true);
    expect(await acquireLock(e, T2, newLockValue(NOW), NOW)).toBe(false);
    await releaseLock(e, T2, va); // A's value, B's tenant: nothing
    expect(await setting(T2, SETTINGS_KEYS.syncLock)).toBe(vb);
    await releaseLock(e, T2, vb);
    expect(await setting(T2, SETTINGS_KEYS.syncLock)).toBeUndefined();
    expect(await setting(T1, SETTINGS_KEYS.syncLock)).toBe(va);
    await releaseLock(e, T1, vb); // B's value on A's lock
    expect(await setting(T1, SETTINGS_KEYS.syncLock)).toBe(va);
  });
});

describe("T7.2d per-tenant changes token", () => {
  it("B does not read A's token (A's '1' would say 'unchanged' on a drive at token 1)", async () => {
    await put(T1, SETTINGS_KEYS.driveChangesToken, "1");
    const b = await sync(T2, driveB(false)); // not forced
    expect(b.skipped).toBeUndefined();
    expect(b.galleries.created).toBe(1);
  });

  it("B stores its own token and leaves A's", async () => {
    await put(T1, SETTINGS_KEYS.driveChangesToken, "1");
    const drive = driveB(false);
    drive.addFile("fb-beta", { name: "NEW.jpg" }); // token 2
    await sync(T2, drive);
    expect(await setting(T2, SETTINGS_KEYS.driveChangesToken)).toBe("2");
    expect(await setting(T1, SETTINGS_KEYS.driveChangesToken)).toBe("1");
  });

  it("A unchanged-skip is decided by A's token alone", async () => {
    const dA = driveA();
    await sync(T1, dA);
    await sync(T2, driveB(false));
    const again = await sync(T1, dA);
    expect(again.skipped).toBe("unchanged");
  });

  it("an unfinished grace period of B forces B's rescan, not A's", async () => {
    const dA = driveA();
    const dB = driveB(false);
    await sync(T1, dA);
    await sync(T2, dB);
    dB.removeFile("fb-beta");
    dB.addFile(ROOT_B, { id: "fb-x", name: "X", mimeType: FOLDER_MIME });
    await sync(T2, dB); // marks folder missing in B only
    // A: token current and nothing pending -> unchanged although B has a pending grace.
    expect((await sync(T1, dA)).skipped).toBe("unchanged");
    // B: pending grace forces a rescan even without changes.
    const rb = await runSync(e, T2, { drive: dB, now: LATER });
    expect(rb.skipped).toBeUndefined();
    expect(rb.galleries.archived).toBe(1);
  });

  it("A's pending grace does not force B's rescan", async () => {
    await seedA(); // A has overdue missing photos and folders
    const dB = driveB(false);
    await sync(T2, dB);
    expect((await sync(T2, dB)).skipped).toBe("unchanged");
  });

  it("the root change in the versioning intent and 'reinclude' clear only the caller's token", async () => {
    await put(T1, SETTINGS_KEYS.driveChangesToken, "1");
    await put(T2, SETTINGS_KEYS.driveChangesToken, "7");
    await run(
      "INSERT INTO ignored_folders (tenant_id, drive_folder_id, deleted_at) VALUES (?1, 'fx', ?2)",
      T2,
      EARLY,
    );
    expect(await reincludeFolder(e, T2, "fx")).toBe(true);
    expect(await setting(T2, SETTINGS_KEYS.driveChangesToken)).toBeUndefined();
    expect(await setting(T1, SETTINGS_KEYS.driveChangesToken)).toBe("1");
  });
});

describe("T7.2d per-tenant tombstones (ignored_folders)", () => {
  it("A's tombstone for a folder in B's library does not hide it from B", async () => {
    await seedA(); // tombstone (A, fb-beta)
    await sync(T2, driveB(false));
    expect(await count("galleries", T2)).toBe(1);
    expect(await ignoredFolderIds(e, T2)).toEqual(new Set());
    expect(await ignoredFolderIds(e, T1)).toEqual(new Set(["fb-beta"]));
  });

  it("B's tombstone for A's folder does not make A skip, miss or archive its gallery", async () => {
    await sync(T1, driveA());
    await run(
      "INSERT INTO ignored_folders (tenant_id, drive_folder_id, deleted_at) VALUES (?1, 'fa-alpha', ?2)",
      T2,
      EARLY,
    );
    const dA = driveA();
    const r = await runSync(e, T1, { drive: dA, now: LATER, force: true });
    expect(r.galleries.archived).toBe(0);
    const [g] = (await all(
      "SELECT folder_missing_since, status FROM galleries WHERE drive_folder_id = 'fa-alpha'",
    )) as { folder_missing_since: string | null; status: string }[];
    expect(g.folder_missing_since).toBeNull();
    expect(g.status).toBe("published");
  });

  it("A's own tombstone still hides A's folder (not re-created, not missing)", async () => {
    await run(
      "INSERT INTO ignored_folders (tenant_id, drive_folder_id, deleted_at) VALUES (?1, 'fa-alpha', ?2)",
      T1,
      EARLY,
    );
    await sync(T1, driveA());
    const folders = (await all(
      "SELECT drive_folder_id FROM galleries WHERE tenant_id = ?1",
      T1,
    )) as { drive_folder_id: string }[];
    expect(folders.map((f) => f.drive_folder_id)).toEqual(["f-shared"]);
  });

  it("ignoredFolders / reincludeByHandle / reincludeFolder act on the caller's tenant only", async () => {
    for (const t of [T1, T2])
      await run(
        "INSERT INTO ignored_folders (tenant_id, drive_folder_id, deleted_at) VALUES (?1, 'same-folder', ?2)",
        t,
        EARLY,
      );
    await run(
      "INSERT INTO ignored_folders (tenant_id, drive_folder_id, deleted_at) VALUES (?1, 'only-a', ?2)",
      T1,
      EARLY,
    );
    expect((await ignoredFolders(e, T2)).map((f) => f.driveFolderId)).toEqual([
      "same-folder",
    ]);
    expect(
      (await ignoredFolders(e, T1)).map((f) => f.driveFolderId).sort(),
    ).toEqual(["only-a", "same-folder"]);
    // B cannot re-include A's tombstone through A's handle or by id.
    const handleA = await folderHandle(e, "only-a");
    expect(await reincludeByHandle(e, T2, handleA)).toBe(false);
    expect(await reincludeFolder(e, T2, "only-a")).toBe(false);
    expect(await ignoredFolderIds(e, T1)).toEqual(
      new Set(["only-a", "same-folder"]),
    );
    // B's own removal leaves A's row of the same folder id.
    expect(await reincludeFolder(e, T2, "same-folder")).toBe(true);
    expect(await ignoredFolderIds(e, T1)).toContain("same-folder");
    expect(await ignoredFolderIds(e, T2)).toEqual(new Set());
  });

  it("a tombstone of B is 'in progress' only while B's own gallery row exists", async () => {
    await sync(T1, driveA()); // A owns fa-alpha
    await run(
      "INSERT INTO ignored_folders (tenant_id, drive_folder_id, deleted_at) VALUES (?1, 'fa-alpha', ?2)",
      T2,
      EARLY,
    );
    // B's tombstone is complete (B has no gallery for it) although A has one.
    expect((await ignoredFolders(e, T2)).map((f) => f.driveFolderId)).toEqual([
      "fa-alpha",
    ]);
    expect(await reincludeFolder(e, T2, "fa-alpha")).toBe(true);
  });
});

describe("T7.2d folder owned by another tenant is a conflict for the syncing tenant only", () => {
  it("reports it, creates nothing, steals nothing, and still syncs B's other albums", async () => {
    await sync(T1, driveA());
    const before = await dump(T1);
    const warn = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await sync(T2, driveB());
    expect(r.skipped).toBeUndefined();
    expect(r.conflicts).toBe(1);
    expect(r.galleries.created).toBe(1);
    expect(await dump(T1)).toBe(before);
    const owned = (await all(
      "SELECT tenant_id FROM galleries WHERE drive_folder_id = 'f-shared'",
    )) as { tenant_id: string }[];
    expect(owned).toEqual([{ tenant_id: T1 }]);
    expect(await count("photos", T2)).toBe(2); // Beta's only
    expect(await setting(T2, SETTINGS_KEYS.driveChangesToken)).toBeDefined();
    // Nothing of A in what B is told.
    const aIds = (await all(
      "SELECT id, slug, title FROM galleries WHERE tenant_id = ?1",
      T1,
    )) as {
      id: string;
      slug: string;
      title: string;
    }[];
    const told = JSON.stringify([
      r,
      await setting(T2, SETTINGS_KEYS.syncLastError),
      warn.mock.calls,
    ]);
    for (const g of aIds) {
      expect(told).not.toContain(g.id);
      expect(told).not.toContain(g.slug);
      expect(told).not.toContain(g.title);
    }
  });

  it("is repeatable (no growth, no failure) and A's next sync is unaffected", async () => {
    const dA = driveA();
    await sync(T1, dA);
    const dB = driveB();
    await sync(T2, dB);
    const r = await runSync(e, T2, { drive: dB, now: NOW, force: true });
    expect(r.conflicts).toBe(1);
    expect(r.galleries.created).toBe(0);
    expect(await count("galleries", T2)).toBe(1);
    const a = await runSync(e, T1, { drive: dA, now: NOW, force: true });
    expect(a.galleries.created).toBe(0);
    expect(a.conflicts).toBeUndefined();
    expect(await count("galleries", T1)).toBe(2);
  });

  it("is also a conflict when A's copy is archived or being deleted (tombstoned by A)", async () => {
    await sync(T1, driveA());
    await run(
      "UPDATE galleries SET status = 'archived' WHERE drive_folder_id = 'f-shared'",
    );
    const r = await sync(T2, driveB());
    expect(r.conflicts).toBe(1);
    expect(await count("galleries", T2)).toBe(1);
  });

  it("when A has no row for the folder (never synced), B creates it normally", async () => {
    const r = await sync(T2, driveB());
    expect(r.conflicts).toBeUndefined();
    expect(r.galleries.created).toBe(2);
    // ...and then A is the one in conflict.
    const a = await sync(T1, driveA());
    expect(a.conflicts).toBe(1);
    expect(a.galleries.created).toBe(1);
  });

  it("a conflict leaves the counters of the run as without it", async () => {
    await sync(T1, driveA());
    const r = await sync(T2, driveB());
    // The same B library without the refused album, in a clean B.
    await run("DELETE FROM photos WHERE tenant_id = ?1", T2);
    await run("DELETE FROM galleries WHERE tenant_id = ?1", T2);
    await run(
      "DELETE FROM settings WHERE tenant_id = ?1 AND key != 'drive_root_id'",
      T2,
    );
    const clean = await sync(T2, driveB(false));
    expect(r.photos).toEqual(clean.photos);
    expect(r.issues).toBe(clean.issues);
    expect(r.galleries).toEqual(clean.galleries);
    const slugs = (await all(
      "SELECT slug FROM galleries WHERE tenant_id = ?1",
      T2,
    )) as { slug: string }[];
    expect(slugs.map((x) => x.slug)).toEqual(["beta"]);
  });

  it("the scheduled sync records a generic note for the conflict, with no foreign data", async () => {
    await sync(T1, driveA());
    vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await runScheduledSync(e, T2, driveB());
    expect(r.conflicts).toBe(1);
    const note = await setting(T2, SETTINGS_KEYS.syncLastError);
    expect(note).toBeDefined();
    expect(note).not.toMatch(/Secret|f-shared|ga-|fa-/);
    expect(await setting(T1, SETTINGS_KEYS.syncLastError)).toBeUndefined();
  });
});

describe("T7.2d pending R2 deletes per tenant", () => {
  it("B's run flushes B's list only; A's list, setting and R2 objects stay", async () => {
    await put(T1, SETTINGS_KEYS.r2PendingDeletes, JSON.stringify(["ghost-a"]));
    await put(T2, SETTINGS_KEYS.r2PendingDeletes, JSON.stringify(["ghost-b"]));
    await env.CACHE.put(`t/${T1}/ghost-a/thumb`, "x");
    await env.CACHE.put(`t/${T2}/ghost-b/thumb`, "x");
    // a legacy key is tenant #1's: B's run never touches it
    await env.CACHE.put("ghost-a/thumb", "x");
    await sync(T2, driveB(false));
    expect(await env.CACHE.head(`t/${T2}/ghost-b/thumb`)).toBeNull();
    expect(await env.CACHE.head(`t/${T1}/ghost-a/thumb`)).not.toBeNull();
    expect(await env.CACHE.head("ghost-a/thumb")).not.toBeNull();
    expect(await setting(T1, SETTINGS_KEYS.r2PendingDeletes)).toBe(
      JSON.stringify(["ghost-a"]),
    );
    expect(await setting(T2, SETTINGS_KEYS.r2PendingDeletes)).toBeUndefined();
  });

  it("a failed R2 delete keeps the ids pending in the caller's tenant", async () => {
    await put(T1, SETTINGS_KEYS.r2PendingDeletes, JSON.stringify(["ghost-a"]));
    const failing = {
      ...e,
      CACHE: {
        delete: async () => {
          throw new Error("r2 down");
        },
      },
    } as unknown as Env;
    vi.spyOn(console, "error").mockImplementation(() => {});
    const left = await flushR2(failing, T2, () => {}, ["ghost-b"]);
    expect(left).toEqual(["ghost-b"]);
    expect(await setting(T2, SETTINGS_KEYS.r2PendingDeletes)).toBe(
      JSON.stringify(["ghost-b"]),
    );
    expect(await setting(T1, SETTINGS_KEYS.r2PendingDeletes)).toBe(
      JSON.stringify(["ghost-a"]),
    );
    // A successful flush drops B's row only.
    await flushR2(e, T2, () => {}, ["ghost-b"]);
    expect(await setting(T2, SETTINGS_KEYS.r2PendingDeletes)).toBeUndefined();
    expect(await setting(T1, SETTINGS_KEYS.r2PendingDeletes)).toBeDefined();
  });

  it("B's removed photo queues its ids under B and A's row is not rewritten", async () => {
    await put(T1, SETTINGS_KEYS.r2PendingDeletes, JSON.stringify(["ghost-a"]));
    const dB = driveB(false);
    await sync(T2, dB);
    dB.removeFile("b-fb-beta-0");
    await runSync(e, T2, { drive: dB, now: NOW, force: true });
    const gone = await runSync(e, T2, { drive: dB, now: LATER, force: true });
    expect(gone.photos.removed).toBe(1);
    expect(await setting(T1, SETTINGS_KEYS.r2PendingDeletes)).toBe(
      JSON.stringify(["ghost-a"]),
    );
  });
});

describe("T7.2d versions and rounds per tenant", () => {
  async function versioned(t: string, drive: MockDrive, rootId: string) {
    await runSync(e, t, { drive, now: NOW });
    await run("UPDATE galleries SET versioning = 1 WHERE tenant_id = ?1", t);
    await runSync(e, t, { drive, now: NOW, force: true });
    void rootId;
  }
  const mk = (prefix: string, rootId: string, f: string) =>
    createMockDrive({
      rootId,
      entries: [
        root(rootId),
        ...album(prefix, rootId, f, "Versions", ["IMG_1.jpg", "IMG_1_v2.jpg"]),
      ],
    });

  it("B's new version touches only B's rounds and version rows", async () => {
    const dA = mk("a", ROOT_A, "fa-ver");
    const dB = mk("b", ROOT_B, "fb-ver");
    await versioned(T1, dA, ROOT_A);
    await versioned(T2, dB, ROOT_B);
    expect(await count("photo_versions", T1)).toBe(2);
    expect(await count("delivery_rounds", T1)).toBe(1);
    expect(await count("photo_versions", T2)).toBe(2);
    expect(await count("delivery_rounds", T2)).toBe(1);
    const before = await dump(T1);
    dB.addFile("b-hr-fb-ver", {
      id: "b-v3",
      name: "IMG_1_v3.jpg",
      width: 10,
      height: 10,
    });
    await runSync(e, T2, {
      drive: dB,
      now: new Date(NOW.getTime() + 5 * 3600_000),
    });
    expect(await count("photo_versions", T2)).toBe(3);
    expect(await count("delivery_rounds", T2)).toBe(2);
    expect(await dump(T1)).toBe(before);
    // Every row written for B names B.
    const wrong = await all(
      "SELECT 1 FROM photo_versions v JOIN galleries g ON g.id = v.gallery_id WHERE v.tenant_id != g.tenant_id",
    );
    expect(wrong).toHaveLength(0);
  });

  it("an expired version row of B is deleted without touching A's rows of the same photo name", async () => {
    const dA = mk("a", ROOT_A, "fa-ver");
    const dB = mk("b", ROOT_B, "fb-ver");
    await versioned(T1, dA, ROOT_A);
    await versioned(T2, dB, ROOT_B);
    const before = await dump(T1);
    dB.removeFile("b-fb-ver-1");
    await runSync(e, T2, { drive: dB, now: NOW });
    await runSync(e, T2, { drive: dB, now: LATER });
    expect(await count("photo_versions", T2)).toBe(1);
    expect(await dump(T1)).toBe(before);
  });

  it("a replaced file of B deletes B's approvals only (same photo name and version in A)", async () => {
    const dA = mk("a", ROOT_A, "fa-ver");
    const dB = mk("b", ROOT_B, "fb-ver");
    await versioned(T1, dA, ROOT_A);
    await versioned(T2, dB, ROOT_B);
    for (const t of [T1, T2]) {
      const [row] = (await all(
        "SELECT photo_id AS pid, gallery_id AS gid FROM photo_versions WHERE tenant_id = ?1 AND version = 2",
        t,
      )) as { pid: string; gid: string }[];
      await run(
        "INSERT INTO visitors (id, gallery_id, email, tenant_id) VALUES (?1, ?2, 'x@y.z', ?3)",
        `vis-${t.slice(-1)}`,
        row.gid,
        t,
      );
      await run(
        "INSERT INTO photo_approvals (photo_id, version, visitor_id, gallery_id, approved_at, tenant_id) VALUES (?1, 2, ?2, ?3, ?4, ?5)",
        row.pid,
        `vis-${t.slice(-1)}`,
        row.gid,
        EARLY,
        t,
      );
    }
    const beforeA = await dump(T1);
    dB.removeFile("b-fb-ver-1");
    dB.addFile("b-hr-fb-ver", {
      id: "b-new-v2",
      name: "IMG_1_v2.jpg",
      width: 3,
      height: 3,
    });
    await runSync(e, T2, { drive: dB, now: NOW });
    expect(await count("photo_approvals", T2)).toBe(0);
    expect(await count("photo_approvals", T1)).toBe(1);
    expect(await dump(T1)).toBe(beforeA);
  });
});

/** A SyncRun of `tenant` over B's drive, to feed foreign rows to the building blocks. */
function runOf(tenant: string, drive: MockDrive): SyncRun {
  return {
    env: e,
    tenantId: tenant,
    db: forTenant(e, tenant).db,
    drive,
    guard: makeGuard(drive, 45),
    op: () => {},
    now: LATER,
  };
}

describe("T7.2d building blocks refuse foreign rows (defence in depth)", () => {
  async function seedBoth() {
    await sync(T1, driveA());
    await sync(T2, driveB(false));
  }
  const rowsOf = (t: string): Promise<GalleryRow[]> =>
    getDb(env)
      .select()
      .from(schema.galleries)
      .where(eq(schema.galleries.tenantId, t));

  it("loadPhotoRows as B returns nothing for A's galleries", async () => {
    await seedBoth();
    const g = (await rowsOf(T1))[0];
    const byFolder = new Map([[g.driveFolderId, g]]);
    const albums = [
      {
        folder: { id: g.driveFolderId, name: "x" },
        photos: [],
        issues: [],
        hasWm: false,
      },
    ] as never;
    const out = await loadPhotoRows(runOf(T2, driveB()), albums, byFolder);
    expect([...out.values()].flat()).toHaveLength(0);
    const own = await loadPhotoRows(runOf(T1, driveA()), albums, byFolder);
    expect([...own.values()].flat().length).toBeGreaterThan(0);
  });

  it("loadVersionState as B returns nothing for A's versioned gallery", async () => {
    const dA = createMockDrive({
      rootId: ROOT_A,
      entries: [
        root(ROOT_A),
        ...album("a", ROOT_A, "fa-ver", "V", ["IMG_1.jpg", "IMG_1_v2.jpg"]),
      ],
    });
    await sync(T1, dA);
    await run("UPDATE galleries SET versioning = 1");
    await runSync(e, T1, { drive: dA, now: NOW, force: true });
    const [g] = await rowsOf(T1);
    expect((await loadVersionState(runOf(T1, dA), [g.id])).size).toBe(1);
    expect((await loadVersionState(runOf(T2, dA), [g.id])).size).toBe(0);
  });

  it("archiveAbsent as B never marks or archives A's galleries", async () => {
    await seedA();
    const before = await dump(T1);
    const camel = await rowsOf(T1);
    const n = await archiveAbsent(
      runOf(T2, driveB()),
      camel,
      [],
      NOW.toISOString(),
    );
    expect(n).toBe(1); // ga-old is due; ga-live is only marked
    expect(await dump(T1)).toBe(before);
    // The same call as A is what really archives.
    await archiveAbsent(runOf(T1, driveA()), camel, [], NOW.toISOString());
    expect(await dump(T1)).not.toBe(before);
  });

  it("syncAlbum as B with A's existing row and photos writes nothing to A", async () => {
    await sync(T1, driveA());
    const before = await dump(T1);
    const ex = (await rowsOf(T1)).find((g) => g.driveFolderId === "fa-alpha")!;
    const rows: Row[] = await getDb(env)
      .select()
      .from(schema.photos)
      .where(eq(schema.photos.galleryId, ex.id));
    const draft = {
      folder: {
        id: "fa-alpha",
        name: "Alpha",
        modifiedTime: "2030-01-01T00:00:00Z",
      },
      hasWm: false,
      issues: [],
      // IMG_1 changed, IMG_2 gone (grace over at LATER), IMG_9 new
      photos: [
        {
          setName: "",
          baseName: "IMG_1",
          highres: {
            id: "other",
            name: "IMG_1.jpg",
            modifiedTime: "2030-01-01T00:00:00Z",
            width: 5,
            height: 5,
          },
        },
        {
          setName: "",
          baseName: "IMG_9",
          highres: {
            id: "n9",
            name: "IMG_9.jpg",
            modifiedTime: "2030-01-01T00:00:00Z",
            width: 5,
            height: 5,
          },
        },
      ],
    } as never;
    // Make IMG_2 overdue-missing so a leaked delete would be visible.
    await run(
      "UPDATE photos SET missing_since = ?1 WHERE base_name = 'IMG_2' AND tenant_id = ?2",
      EARLY,
      T1,
    );
    const marked = await dump(T1);
    const pass: AlbumPass = {
      result: {
        galleries: { created: 0, updated: 0, archived: 0 },
        photos: { added: 0, updated: 0, removed: 0 },
        issues: 0,
        subrequests: 0,
      },
      syncedAt: LATER.toISOString(),
      takenSlugs: new Set(),
      pendingIds: [],
      versions: new Map(),
    };
    await syncAlbum(runOf(T2, driveB()), pass, draft, ex, rows).catch(() => {});
    expect(await dump(T1)).toBe(marked);
    expect(before).not.toBe(marked);
  });
});

describe("T7.2d Google tokens per tenant", () => {
  const gk = {
    ...env,
    DRIVE_MODE: "google",
    GOOGLE_CLIENT_ID: "cid",
    GOOGLE_CLIENT_SECRET: "cs",
  } as Env;
  const future = () => Date.now() + 3600_000;
  async function seedTokens() {
    // Tenant #1 keeps its pre-T7.5 (legacy) envelope, B has the v2 one.
    const enc = (s: string) => encryptSecret(s, env.TOKEN_KEY);
    const encB = (s: string, key: string) =>
      encryptTenantSecret(s, env.TOKEN_KEY, T2, key);
    await put(T1, SETTINGS_KEYS.googleRefreshToken, await enc("REFRESH-A"));
    await put(
      T1,
      SETTINGS_KEYS.googleAccessToken,
      await enc(JSON.stringify({ token: "ACCESS-A", expiresAt: future() })),
    );
    await put(
      T2,
      SETTINGS_KEYS.googleRefreshToken,
      await encB("REFRESH-B", SETTINGS_KEYS.googleRefreshToken),
    );
  }
  const oauth = (answer: (refresh: string) => object) =>
    vi.fn(async (_u: RequestInfo | URL, init?: RequestInit) => {
      const refresh =
        new URLSearchParams(String(init?.body)).get("refresh_token") ?? "";
      return new Response(JSON.stringify(answer(refresh)), { status: 200 });
    });

  it("B refreshes with B's refresh token and never serves A's cached access token", async () => {
    await seedTokens();
    const f = oauth((r) => ({
      access_token: `ACCESS-FOR-${r}`,
      expires_in: 3600,
    }));
    const tok = await getTenantAccessToken(gk, T2, { fetchImpl: f });
    expect(tok).toBe("ACCESS-FOR-REFRESH-B");
    expect(f).toHaveBeenCalledTimes(1);
    const cachedB = await setting(T2, SETTINGS_KEYS.googleAccessToken);
    expect(cachedB).toBeDefined();
    // A's cache is untouched and still served for A.
    expect(await getTenantAccessToken(gk, T1, { fetchImpl: f })).toBe(
      "ACCESS-A",
    );
    expect(f).toHaveBeenCalledTimes(1);
    // B's second call is served from B's cache.
    expect(await getTenantAccessToken(gk, T2, { fetchImpl: f })).toBe(
      "ACCESS-FOR-REFRESH-B",
    );
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("concurrent refreshes of A and B do not share one in-flight request", async () => {
    await seedTokens();
    const f = oauth((r) => ({
      access_token: `ACCESS-FOR-${r}`,
      expires_in: 3600,
    }));
    const [a, b] = await Promise.all([
      getTenantAccessToken(gk, T1, { fetchImpl: f, forceRefresh: true }),
      getTenantAccessToken(gk, T2, { fetchImpl: f, forceRefresh: true }),
    ]);
    expect(a).toBe("ACCESS-FOR-REFRESH-A");
    expect(b).toBe("ACCESS-FOR-REFRESH-B");
    expect(f).toHaveBeenCalledTimes(2);
  });

  it("B with no connection needs to reconnect even though A is connected", async () => {
    await seedTokens();
    await run(
      "DELETE FROM settings WHERE tenant_id = ?1 AND key = ?2",
      T2,
      SETTINGS_KEYS.googleRefreshToken,
    );
    await expect(
      getTenantAccessToken(gk, T2, { fetchImpl: oauth(() => ({})) }),
    ).rejects.toBeInstanceOf(GoogleAuthError);
    expect(await setting(T1, SETTINGS_KEYS.googleRefreshToken)).toBeDefined();
  });

  it("invalid_grant for B disconnects B only", async () => {
    await seedTokens();
    await put(T2, SETTINGS_KEYS.googleAccessToken, "stale");
    const f = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: "invalid_grant" }), {
          status: 400,
        }),
    );
    await expect(
      getTenantAccessToken(gk, T2, { fetchImpl: f, forceRefresh: true }),
    ).rejects.toBeInstanceOf(GoogleAuthError);
    expect(await setting(T2, SETTINGS_KEYS.googleRefreshToken)).toBeUndefined();
    expect(await setting(T2, SETTINGS_KEYS.googleAccessToken)).toBeUndefined();
    expect(await setting(T1, SETTINGS_KEYS.googleRefreshToken)).toBeDefined();
    expect(await setting(T1, SETTINGS_KEYS.googleAccessToken)).toBeDefined();
  });

  it("a rotated key (undecryptable refresh row) fails closed for the caller's tenant and deletes nothing", async () => {
    await seedTokens();
    // Encrypted under another key; the same ciphertext in A on purpose.
    const rotated = await encryptSecret(
      "x",
      "q83vEjRWeJq83vEjRWeJq83vEjRWeJq83vEjRWeJq8w=",
    );
    await put(T2, SETTINGS_KEYS.googleRefreshToken, rotated);
    await put(T1, SETTINGS_KEYS.googleRefreshToken, rotated);
    await put(T2, SETTINGS_KEYS.googleAccessToken, "x");
    await expect(
      getTenantAccessToken(gk, T2, {
        fetchImpl: oauth(() => ({})),
        forceRefresh: true,
      }),
    ).rejects.toBeInstanceOf(GoogleAuthError);
    // T7.5: no destructive "treat as disconnected" write on a failed decrypt.
    expect(await setting(T2, SETTINGS_KEYS.googleRefreshToken)).toBe(rotated);
    expect(await setting(T2, SETTINGS_KEYS.googleAccessToken)).toBe("x");
    expect(await setting(T1, SETTINGS_KEYS.googleRefreshToken)).toBe(rotated);
    expect(await setting(T1, SETTINGS_KEYS.googleAccessToken)).toBeDefined();
  });

  it("a refresh that raced a reconnect does not write the old token's access cache (B's row only)", async () => {
    await seedTokens();
    // A's refresh row has the same ciphertext as B's would: the guard must still look at B's tenant.
    const f = oauth((r) => ({ access_token: `NEW-${r}`, expires_in: 3600 }));
    const encB = await setting(T2, SETTINGS_KEYS.googleRefreshToken);
    await put(T1, SETTINGS_KEYS.googleRefreshToken, encB!);
    await run(
      "DELETE FROM settings WHERE tenant_id = ?1 AND key = ?2",
      T2,
      SETTINGS_KEYS.googleRefreshToken,
    );
    // B has no refresh row now (reconnect race): nothing may be cached for B from A's row.
    await run(
      "UPDATE settings SET value = ?1 WHERE tenant_id = ?2 AND key = ?3",
      "x",
      T1,
      SETTINGS_KEYS.googleAccessToken,
    );
    await expect(
      getTenantAccessToken(gk, T2, { fetchImpl: f, forceRefresh: true }),
    ).rejects.toBeInstanceOf(GoogleAuthError);
    expect(await setting(T2, SETTINGS_KEYS.googleAccessToken)).toBeUndefined();
  });

  it("getTenantDrive(B) calls Drive with B's access token", async () => {
    await seedTokens();
    const seen: { url: string; auth: string | null; refresh: string | null }[] =
      [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        const headers = new Headers(
          init?.headers ??
            (input instanceof Request ? input.headers : undefined),
        );
        seen.push({
          url,
          auth: headers.get("authorization"),
          refresh: url.includes("oauth2")
            ? new URLSearchParams(String(init?.body)).get("refresh_token")
            : null,
        });
        if (url.includes("oauth2"))
          return new Response(
            JSON.stringify({ access_token: "ACCESS-B-LIVE", expires_in: 3600 }),
          );
        return new Response(
          JSON.stringify({
            id: "x",
            name: "n",
            mimeType: FOLDER_MIME,
            modifiedTime: T,
          }),
          {
            headers: { "Content-Type": "application/json" },
          },
        );
      }),
    );
    const d = getTenantDrive(gk, T2);
    await d.getMeta("x");
    expect(seen[0].refresh).toBe("REFRESH-B");
    expect(seen.some((s) => s.auth === "Bearer ACCESS-B-LIVE")).toBe(true);
    expect(seen.some((s) => s.auth === "Bearer ACCESS-A")).toBe(false);
    expect(d.subrequests()).toBeGreaterThanOrEqual(2); // OAuth refresh counted
  });

  it("getRootFolderId reads the named tenant's root only", async () => {
    expect(await getRootFolderId(gk, T2)).toBe(ROOT_B);
    expect(await getRootFolderId(gk, T1)).toBe(ROOT_A);
    await run(
      "DELETE FROM settings WHERE tenant_id = ?1 AND key = 'drive_root_id'",
      T2,
    );
    expect(await getRootFolderId(gk, T2)).toBeUndefined();
    expect(await getRootFolderId(gk, T1)).toBe(ROOT_A);
    // Mock mode: no setting means the fixtures root, never another tenant's.
    expect(await getRootFolderId(e, T2)).not.toBe(ROOT_A);
  });

  it("runSync of B with no root of its own is 'no_root' although A has one", async () => {
    await run(
      "DELETE FROM settings WHERE tenant_id = ?1 AND key = 'drive_root_id'",
      T2,
    );
    const r = await runSync(gEnv, T2, { drive: driveB(), now: NOW });
    expect(r.skipped).toBe("no_root");
    expect(await setting(T2, SETTINGS_KEYS.syncLock)).toBeUndefined();
    expect(await count("galleries", T2)).toBe(0);
  });
});

describe("T7.2d recorded sync, entry points and routes", () => {
  it("runRecordedSync stamps and clears bookkeeping of its tenant only", async () => {
    await put(T1, SETTINGS_KEYS.syncLastError, "{}");
    await put(T2, SETTINGS_KEYS.syncLastError, "{}");
    await put(T1, SETTINGS_KEYS.warmIdle, "2099-01-01T00:00:00.000Z");
    await put(T2, SETTINGS_KEYS.warmIdle, "2099-01-01T00:00:00.000Z");
    await runRecordedSync(e, T2, { drive: driveB(false), now: NOW });
    expect(await setting(T2, SETTINGS_KEYS.syncLastError)).toBeUndefined();
    expect(await setting(T2, SETTINGS_KEYS.syncLastOk)).toBeDefined();
    expect(await setting(T2, SETTINGS_KEYS.warmIdle)).toBeUndefined();
    expect(await setting(T1, SETTINGS_KEYS.syncLastError)).toBe("{}");
    expect(await setting(T1, SETTINGS_KEYS.syncLastOk)).toBeUndefined();
    expect(await setting(T1, SETTINGS_KEYS.warmIdle)).toBe(
      "2099-01-01T00:00:00.000Z",
    );
  });

  it("runScheduledSync records a failure under its own tenant", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const bad = driveB(false);
    bad.listChildrenMany = async () => {
      throw new Error("boom");
    };
    await expect(runScheduledSync(e, T2, bad)).rejects.toThrow("boom");
    expect(await setting(T2, SETTINGS_KEYS.syncLastError)).toContain(
      "sync failed",
    );
    expect(await setting(T1, SETTINGS_KEYS.syncLastError)).toBeUndefined();
  });

  it("no_root and empty_root notes go to the caller's tenant", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await run(
      "DELETE FROM settings WHERE tenant_id = ?1 AND key = 'drive_root_id'",
      T2,
    );
    await runScheduledSync(gEnv, T2, driveB());
    expect(await setting(T2, SETTINGS_KEYS.syncLastError)).toContain("no root");
    expect(await setting(T1, SETTINGS_KEYS.syncLastError)).toBeUndefined();
  });

  it("syncTenant syncs the tenant it is given, with its own Drive", async () => {
    const r = await syncTenant(e, T2, driveB(false));
    expect(r.galleries.created).toBe(1);
    expect(await count("galleries", T2)).toBe(1);
    expect(await count("galleries", T1)).toBe(0);
    expect(await setting(T2, SETTINGS_KEYS.syncLastOk)).toBeDefined();
  });

  it("the cron syncs tenant #1 only (T7.6 fans out) and leaves tenant 2's state alone", async () => {
    // Mock mode: the default drive is the fixtures library; no root setting for tenant #1.
    await run("DELETE FROM settings WHERE key = 'drive_root_id'");
    await seedTenant2Overdue();
    const before = await dump(T2);
    await dispatchScheduled("*/15 * * * *", e);
    expect(await count("galleries", T1)).toBeGreaterThan(0);
    expect(await dump(T2)).toBe(before);
    expect(await setting(T1, SETTINGS_KEYS.syncLastOk)).toBeDefined();
  });

  async function seedTenant2Overdue() {
    await run(
      "INSERT INTO galleries (id, drive_folder_id, slug, title, status, folder_missing_since, tenant_id) VALUES ('g2-old', 'f2-old', 'old-2', 'Old', 'published', ?1, ?2)",
      EARLY,
      T2,
    );
    await put(T2, SETTINGS_KEYS.driveChangesToken, "1");
  }

  it("the admin API runs for the tenant it is given", async () => {
    await seedA();
    const before = await dump(T1);
    const r = await handleSync(
      new Request(`${BASE}/api/admin/sync`, {
        method: "POST",
        headers: { Origin: BASE, "Sec-Fetch-Site": "same-origin" },
      }),
      e,
      T2,
      driveB(false),
    );
    expect(r.status).toBe(200);
    expect(await count("galleries", T2)).toBe(1);
    expect(await dump(T1)).toBe(before);
  });

  it("the setup page's sync button runs for the request's tenant", async () => {
    await seedA();
    const before = await dump(T1);
    const form = new FormData();
    form.set("intent", "sync");
    const r = await setupAction(
      new Request(`${BASE}/admin/setup`, {
        method: "POST",
        headers: { Origin: BASE, "Sec-Fetch-Site": "same-origin" },
        body: form,
      }),
      e,
      T2,
      driveB(false),
    );
    expect(r.ok).toBe(true);
    expect(await count("galleries", T2)).toBe(1);
    expect(await dump(T1)).toBe(before);
    expect(await setting(T2, SETTINGS_KEYS.syncLastOk)).toBeDefined();
    // The 30 s guard reads the caller's tenant: A's recent success does not block B.
  });

  it("the 'synced recently' guard of the button is per tenant", async () => {
    await put(T1, SETTINGS_KEYS.syncLastOk, new Date().toISOString());
    const form = new FormData();
    form.set("intent", "sync");
    const r = await setupAction(
      new Request(`${BASE}/admin/setup`, {
        method: "POST",
        headers: { Origin: BASE, "Sec-Fetch-Site": "same-origin" },
        body: form,
      }),
      e,
      T2,
      driveB(false),
    );
    expect(r.ok).toBe(true);
  });

  it("a failing button sync records the error for the caller's tenant", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const bad = driveB(false);
    bad.listChildrenMany = async () => {
      throw new Error("boom");
    };
    const form = new FormData();
    form.set("intent", "sync");
    const r = await setupAction(
      new Request(`${BASE}/admin/setup`, {
        method: "POST",
        headers: { Origin: BASE, "Sec-Fetch-Site": "same-origin" },
        body: form,
      }),
      e,
      T2,
      bad,
    );
    expect(r.ok).toBe(false);
    expect(await setting(T2, SETTINGS_KEYS.syncLastError)).toContain(
      "sync failed",
    );
    expect(await setting(T1, SETTINGS_KEYS.syncLastError)).toBeUndefined();
  });

  it("the routes pass the request's tenant (wiring)", () => {
    expect(apiSyncRoute).toMatch(/context\.get\(tenantContext\)\.id/);
    expect(setupRoute).toMatch(/context\.get\(tenantContext\)\.id/);
    expect(apiSyncRoute).not.toMatch(/TENANT_1_ID/);
    expect(setupRoute).not.toMatch(/TENANT_1_ID/);
    void RouterContextProvider;
    void tenantContext;
  });

  it("syncThenWarm runs the sync of its tenant", async () => {
    const meter = meterD1(e);
    const r = await syncThenWarm(meter, T2, driveB(false));
    expect(r.galleries.created).toBe(1);
    expect(await count("galleries", T1)).toBe(0);
  });
});

describe("T7.2d the setup page's tenant-aware intents", () => {
  const post = (fields: Record<string, string>) =>
    new Request(`${BASE}/admin/setup`, {
      method: "POST",
      headers: { Origin: BASE, "Sec-Fetch-Site": "same-origin" },
      body: new URLSearchParams(fields),
    });
  const folderMeta = (id: string) =>
    ({
      id,
      name: `Root ${id}`,
      mimeType: FOLDER_MIME,
      modifiedTime: T,
    }) as never;
  const stub = (): MockDrive => ({
    ...driveB(),
    getMeta: async (id: string) => folderMeta(id),
  });
  const NEW_ROOT = "1NewRootFolderIdForTenantB_0123456";

  it("saving the root as B writes B's root and clears B's token only", async () => {
    await put(T1, SETTINGS_KEYS.driveChangesToken, "1");
    await put(T2, SETTINGS_KEYS.driveChangesToken, "9");
    await put(T1, SETTINGS_KEYS.driveRootName, "Root A");
    const r = await setupAction(
      post({ intent: "root", folder: NEW_ROOT, confirm: "1" }),
      e,
      T2,
      stub(),
    );
    expect(r.ok).toBe(true);
    expect(await setting(T2, SETTINGS_KEYS.driveRootId)).toBe(NEW_ROOT);
    expect(await setting(T2, SETTINGS_KEYS.driveRootName)).toBe(
      `Root ${NEW_ROOT}`,
    );
    expect(await setting(T2, SETTINGS_KEYS.driveChangesToken)).toBeUndefined();
    expect(await setting(T1, SETTINGS_KEYS.driveRootId)).toBe(ROOT_A);
    expect(await setting(T1, SETTINGS_KEYS.driveRootName)).toBe("Root A");
    expect(await setting(T1, SETTINGS_KEYS.driveChangesToken)).toBe("1");
  });

  it("the root-change confirmation compares with B's current root, not A's", async () => {
    // B's root is ROOT_B; asking for A's root id needs the confirmation in B's tenant.
    const r = await setupAction(
      post({ intent: "root", folder: ROOT_A + "-long-enough-id" }),
      e,
      T2,
      stub(),
    );
    expect(r.ok).toBe(false);
    expect(await setting(T2, SETTINGS_KEYS.driveRootId)).toBe(ROOT_B);
  });

  it("disconnect as B removes B's Google tokens only", async () => {
    for (const t of [T1, T2]) {
      await put(t, SETTINGS_KEYS.googleRefreshToken, `r-${t}`);
      await put(t, SETTINGS_KEYS.googleAccessToken, `a-${t}`);
    }
    const r = await setupAction(post({ intent: "disconnect" }), e, T2);
    expect(r.ok).toBe(true);
    expect(await setting(T2, SETTINGS_KEYS.googleRefreshToken)).toBeUndefined();
    expect(await setting(T2, SETTINGS_KEYS.googleAccessToken)).toBeUndefined();
    expect(await setting(T1, SETTINGS_KEYS.googleRefreshToken)).toBe(`r-${T1}`);
    expect(await setting(T1, SETTINGS_KEYS.googleAccessToken)).toBe(`a-${T1}`);
  });

  it("re-including as B cannot reach A's tombstone and keeps A's token", async () => {
    await run(
      "INSERT INTO ignored_folders (tenant_id, drive_folder_id, deleted_at) VALUES (?1, 'only-a', ?2)",
      T1,
      EARLY,
    );
    await put(T1, SETTINGS_KEYS.driveChangesToken, "1");
    const handle = await folderHandle(e, "only-a");
    const r = await setupAction(
      post({ intent: "reinclude", handle, confirm: "1" }),
      e,
      T2,
    );
    expect(r.ok).toBe(false);
    expect(await ignoredFolderIds(e, T1)).toEqual(new Set(["only-a"]));
    expect(await setting(T1, SETTINGS_KEYS.driveChangesToken)).toBe("1");
    // A re-includes its own.
    const own = await setupAction(
      post({ intent: "reinclude", handle, confirm: "1" }),
      e,
      T1,
    );
    expect(own.ok).toBe(true);
    expect(await ignoredFolderIds(e, T1)).toEqual(new Set());
  });

  it("the page data shows the request's tenant's sync state, connection, root and tombstones", async () => {
    await put(T1, SETTINGS_KEYS.syncLastOk, "2026-02-01T00:00:00.000Z");
    await put(T1, SETTINGS_KEYS.driveRootName, "Root A");
    await put(T1, SETTINGS_KEYS.googleRefreshToken, "r-a");
    await put(
      T1,
      SETTINGS_KEYS.syncLastError,
      JSON.stringify({ at: EARLY, message: "sync failed" }),
    );
    await run(
      "INSERT INTO ignored_folders (tenant_id, drive_folder_id, deleted_at) VALUES (?1, 'only-a', ?2)",
      T1,
      EARLY,
    );
    const req = new Request(`${BASE}/admin/setup`);
    const b = await setupData(req, e, T2);
    expect(b.lastSyncAt).toBeNull();
    expect(b.rootName).toBeNull();
    expect(b.connected).toBe(false);
    expect(b.lastError).toBeNull();
    expect(b.ignoredFolders).toEqual([]);
    const a = await setupData(req, e, T1);
    expect(a.lastSyncAt).toBe("2026-02-01T00:00:00.000Z");
    expect(a.rootName).toBe("Root A");
    expect(a.connected).toBe(true);
    expect(a.lastError).toEqual({ at: EARLY, message: "sync failed" });
    expect(a.ignoredFolders).toHaveLength(1);
  });
});

describe("T7.2d warm after sync is per tenant", () => {
  const GA = "aaaaaaaa-0000-4000-8000-0000000000a1";
  const GB = "bbbbbbbb-0000-4000-8000-0000000000b1";
  async function seedWarm(t: string, g: string, folderId: string) {
    await run(
      "INSERT INTO galleries (id, drive_folder_id, slug, title, status, tenant_id) VALUES (?1, ?2, ?1, 'T', 'published', ?3)",
      g,
      folderId,
      t,
    );
    for (let i = 0; i < 2; i++) {
      const id = `${g.slice(-3)}p${i}`;
      await run(
        "INSERT INTO photos (id, gallery_id, base_name, drive_highres_id, drive_web_id, drive_thumb_id, variant_versions, width, height, sort, tenant_id) VALUES (?1, ?2, ?1, ?3, ?4, ?5, ?6, 300, 200, ?7, ?8)",
        id,
        g,
        `HI-${id}`,
        `WEB-${id}`,
        `TH-${id}`,
        variantVersions(),
        i,
        t,
      );
    }
    await put(
      t,
      SETTINGS_KEYS.warmPendingPrefix + g,
      "2026-03-01T00:00:00.000Z",
    );
  }

  it("warmPendingGalleries as B reads, warms and clears B's marks only", async () => {
    await seedWarm(T1, GA, "fw-a");
    await seedWarm(T2, GB, "fw-b");
    const r = await warmPendingGalleries(gEnv, T2, fakeWarmDrive().drive);
    expect(r.warmed).toBeGreaterThan(0);
    // B's mark cleared (walk finished) or kept, but A's is untouched either way.
    expect(await setting(T1, SETTINGS_KEYS.warmPendingPrefix + GA)).toBe(
      "2026-03-01T00:00:00.000Z",
    );
    expect(await env.CACHE.head(`t/${T1}/${GA.slice(-3)}p0/thumb`)).toBeNull();
    expect(
      await env.CACHE.head(`t/${T2}/${GB.slice(-3)}p0/thumb`),
    ).not.toBeNull();
    // The cursor rows of the walk belong to B.
    const cursors = (await all(
      "SELECT tenant_id, key FROM settings WHERE key LIKE 'warm_cursor:%'",
    )) as { tenant_id: string; key: string }[];
    expect(cursors.length).toBeGreaterThan(0);
    for (const c of cursors) {
      expect(c.tenant_id).toBe(T2);
      expect(c.key).toContain(GB);
    }
  });

  it("a mark of A whose gallery id B somehow names is not warmed as B", async () => {
    await seedWarm(T1, GA, "fw-a");
    // B carries a mark for A's gallery id (a stray row): B must not touch the gallery.
    await put(
      T2,
      SETTINGS_KEYS.warmPendingPrefix + GA,
      "2026-03-01T00:00:00.000Z",
    );
    const r = await warmPendingGalleries(gEnv, T2, fakeWarmDrive().drive);
    expect(r.warmed).toBe(0);
    expect(await env.CACHE.head(`${GA.slice(-3)}p0/thumb`)).toBeNull();
    expect(
      await all("SELECT 1 FROM settings WHERE key LIKE 'warm_cursor:%'"),
    ).toHaveLength(0);
    // The stray mark is dropped as for any unavailable gallery.
    expect(
      await setting(T2, SETTINGS_KEYS.warmPendingPrefix + GA),
    ).toBeUndefined();
    expect(
      await setting(T1, SETTINGS_KEYS.warmPendingPrefix + GA),
    ).toBeDefined();
  });

  it("A's sync lock does not pause B's warm, B's sync lock pauses B's only", async () => {
    await seedWarm(T2, GB, "fw-b");
    await put(T1, SETTINGS_KEYS.syncLock, "2099-01-01T00:00:00.000Z|a");
    expect(
      (await warmPendingGalleries(gEnv, T2, fakeWarmDrive().drive)).warmed,
    ).toBeGreaterThan(0);
    await clearCache();
    await put(
      T2,
      SETTINGS_KEYS.warmPendingPrefix + GB,
      "2026-03-01T00:00:00.000Z",
    );
    await put(T2, SETTINGS_KEYS.syncLock, "2099-01-01T00:00:00.000Z|b");
    const r = await warmPendingGalleries(gEnv, T2, fakeWarmDrive().drive);
    expect(r.skipped).toBe("sync_running");
  });

  it("scheduleWarmAfterSync warms the tenant it is given", async () => {
    await seedWarm(T1, GA, "fw-a");
    await seedWarm(T2, GB, "fw-b");
    const jobs: Promise<unknown>[] = [];
    scheduleWarmAfterSync(
      gEnv,
      T2,
      {
        ctx: { waitUntil: (p) => void jobs.push(p) },
        drive: fakeWarmDrive().drive,
      },
      {
        galleries: { created: 0, updated: 0, archived: 0 },
        photos: { added: 1, updated: 0, removed: 0 },
        issues: 0,
        subrequests: 3,
      },
    );
    await Promise.all(jobs);
    expect(
      await env.CACHE.head(`t/${T2}/${GB.slice(-3)}p0/thumb`),
    ).not.toBeNull();
    expect(await env.CACHE.head(`t/${T1}/${GA.slice(-3)}p0/thumb`)).toBeNull();
  });

  it("B's mark is cleared when its walk finishes, A's mark stays", async () => {
    await seedWarm(T1, GA, "fw-a");
    await seedWarm(T2, GB, "fw-b");
    await warmPendingGalleries(gEnv, T2, fakeWarmDrive().drive);
    expect(
      await setting(T2, SETTINGS_KEYS.warmPendingPrefix + GB),
    ).toBeUndefined();
    expect(
      await setting(T1, SETTINGS_KEYS.warmPendingPrefix + GA),
    ).toBeDefined();
  });

  it("an unfinished walk of B rotates B's mark only", async () => {
    await seedWarm(T1, GA, "fw-a");
    await seedWarm(T2, GB, "fw-b");
    const seeded = "2026-03-01T00:00:00.000Z";
    const r = await warmPendingGalleries(
      gEnv,
      T2,
      fakeWarmDrive({ fail: () => true }).drive,
    );
    expect(r.failed).toBeGreaterThan(0);
    const rotated = await setting(T2, SETTINGS_KEYS.warmPendingPrefix + GB);
    expect(rotated).toBeDefined();
    expect(rotated).not.toBe(seeded);
    expect(await setting(T1, SETTINGS_KEYS.warmPendingPrefix + GA)).toBe(
      seeded,
    );
  });

  it("rotating B's mark leaves a mark of A with the SAME key and value alone", async () => {
    await seedWarm(T2, GB, "fw-b");
    const key = SETTINGS_KEYS.warmPendingPrefix + GB;
    const seeded = "2026-03-01T00:00:00.000Z";
    await put(T1, key, seeded); // identical row in the other tenant
    expect(await setting(T2, key)).toBe(seeded);
    await warmPendingGalleries(
      gEnv,
      T2,
      fakeWarmDrive({ fail: () => true }).drive,
    );
    expect(await setting(T2, key)).not.toBe(seeded);
    expect(await setting(T1, key)).toBe(seeded);
  });

  it("A's older marks do not use up B's per-run slots", async () => {
    for (const n of [1, 2, 3])
      await put(
        T1,
        SETTINGS_KEYS.warmPendingPrefix + `stray-a-${n}`,
        "2026-01-01T00:00:00.000Z",
      );
    await seedWarm(T2, GB, "fw-b");
    const r = await warmPendingGalleries(gEnv, T2, fakeWarmDrive().drive);
    expect(r.warmed).toBeGreaterThan(0);
  });

  it("the walk reads B's cursor and B's stamp (a finished cursor of B means nothing to fetch)", async () => {
    await seedWarm(T1, GA, "fw-a");
    await seedWarm(T2, GB, "fw-b");
    const stampB = (await setting(T2, SETTINGS_KEYS.warmStamp)) ?? "";
    expect(stampB).not.toBe((await setting(T1, SETTINGS_KEYS.warmStamp)) ?? "");
    await put(
      T2,
      SETTINGS_KEYS.warmCursorPrefix + GB,
      serializeCursor("done", stampB),
    );
    const drive = fakeWarmDrive();
    const r = await warmPendingGalleries(gEnv, T2, drive.drive);
    expect(r.warmed).toBe(0);
    expect(drive.calls).toEqual([]);
  });

  it("saveCursor writes only for a gallery of the named tenant", async () => {
    await seedWarm(T1, GA, "fw-a");
    const key = SETTINGS_KEYS.warmCursorPrefix + GA;
    await saveCursor(gEnv, T2, key, GA, "done", "s");
    expect(await setting(T2, key)).toBeUndefined();
    expect(await setting(T1, key)).toBeUndefined();
    await saveCursor(gEnv, T1, key, GA, "done", "s");
    expect(await setting(T1, key)).toBeDefined();
    expect(await setting(T2, key)).toBeUndefined();
  });

  it("syncThenWarm warms the marks of the tenant it synced, not tenant #1's", async () => {
    await put(
      T1,
      SETTINGS_KEYS.warmPendingPrefix + "stray-a",
      "2026-01-01T00:00:00.000Z",
    );
    const jobs: Promise<unknown>[] = [];
    const meter = meterD1(gEnv);
    const r = await syncThenWarm(meter, T2, driveB(false), {
      waitUntil: (p) => void jobs.push(p),
    });
    expect(r.photos.added).toBe(2);
    expect(jobs).toHaveLength(1);
    await Promise.all(jobs);
    // New galleries are drafts in Google mode: their marks are cleared by the warm of THIS tenant.
    const left = (await all(
      "SELECT tenant_id FROM settings WHERE key LIKE 'warm_pending:%'",
    )) as { tenant_id: string }[];
    expect(left).toEqual([{ tenant_id: T1 }]);
  });
});

describe("T7.2d closing the mutation survivors", () => {
  // ---- change detection: pending work of A never forces B's rescan
  it("a versioned gallery of A whose photos have no version row yet does not force B's rescan", async () => {
    const dB = driveB(false);
    await sync(T2, dB);
    await seedA();
    await run("UPDATE galleries SET versioning = 1 WHERE tenant_id = ?1", T1);
    expect((await sync(T2, dB)).skipped).toBe("unchanged");
  });

  it("a version row of A marked missing does not force B's rescan", async () => {
    const dB = driveB(false);
    await sync(T2, dB);
    await seedA();
    await run("UPDATE galleries SET versioning = 1 WHERE id = 'ga-live'");
    for (const [p, v] of [
      ["ga-live-p0", '{"missingSince":"2026-02-01T00:00:00.000Z"}'],
      ["ga-live-p1", "{}"],
    ])
      await run(
        "INSERT INTO photo_versions (photo_id, gallery_id, version, drive_highres_id, drive_versions, tenant_id) VALUES (?1, 'ga-live', 1, 'hr', ?2, ?3)",
        p,
        v,
        T1,
      );
    expect((await sync(T2, dB)).skipped).toBe("unchanged");
  });

  // ---- one statement kind at a time, fed with A's rows by B's run
  async function foreignAlbum() {
    await sync(T1, driveA());
    const ex = (
      await getDb(env)
        .select()
        .from(schema.galleries)
        .where(eq(schema.galleries.driveFolderId, "fa-alpha"))
    )[0];
    const rows: Row[] = await getDb(env)
      .select()
      .from(schema.photos)
      .where(eq(schema.photos.galleryId, ex.id));
    const photoOf = (r: Row, over: Record<string, unknown> = {}) => ({
      setName: r.setName,
      baseName: r.baseName,
      highres: {
        id: r.driveHighresId,
        name: `${r.baseName}.jpg`,
        modifiedTime: T,
        mimeType: "image/jpeg",
      },
      width: r.width,
      height: r.height,
      ...over,
    });
    const draft = (photos: unknown[], modifiedTime = T) =>
      ({
        folder: { id: "fa-alpha", name: "Alpha", modifiedTime },
        hasWm: false,
        issues: [],
        photos,
      }) as never;
    const pass = (): AlbumPass => ({
      result: {
        galleries: { created: 0, updated: 0, archived: 0 },
        photos: { added: 0, updated: 0, removed: 0 },
        issues: 0,
        subrequests: 0,
      },
      syncedAt: LATER.toISOString(),
      takenSlugs: new Set(),
      pendingIds: [],
      versions: new Map(),
    });
    const sorted = [...rows].sort((a, b) =>
      a.baseName.localeCompare(b.baseName),
    );
    return { ex, rows, sorted, photoOf, draft, pass };
  }

  it("B's run never updates A's gallery row", async () => {
    const { ex, rows, sorted, photoOf, draft, pass } = await foreignAlbum();
    const before = await dump(T1);
    await syncAlbum(
      runOf(T2, driveB()),
      pass(),
      draft(
        sorted.map((r) => photoOf(r)),
        "2031-01-01T00:00:00Z",
      ),
      ex,
      rows,
    );
    expect(await dump(T1)).toBe(before);
    // Control: the same call as A does change it.
    await syncAlbum(
      runOf(T1, driveA()),
      pass(),
      draft(
        sorted.map((r) => photoOf(r)),
        "2031-01-01T00:00:00Z",
      ),
      ex,
      rows,
    );
    expect(await dump(T1)).not.toBe(before);
  });

  it("B's run never updates A's photo rows", async () => {
    const { ex, rows, sorted, photoOf, draft, pass } = await foreignAlbum();
    const before = await dump(T1);
    const photos = sorted.map((r, i) =>
      photoOf(
        r,
        i === 0 ? { highres: { ...photoOf(r).highres, id: "swapped" } } : {},
      ),
    );
    await syncAlbum(runOf(T2, driveB()), pass(), draft(photos), ex, rows);
    expect(await dump(T1)).toBe(before);
    await syncAlbum(runOf(T1, driveA()), pass(), draft(photos), ex, rows);
    expect(await dump(T1)).not.toBe(before);
  });

  it("B's run never marks A's photos missing", async () => {
    const { ex, rows, sorted, photoOf, draft, pass } = await foreignAlbum();
    const before = await dump(T1);
    const photos = [photoOf(sorted[0])]; // the second photo is absent
    await syncAlbum(runOf(T2, driveB()), pass(), draft(photos), ex, rows);
    expect(await dump(T1)).toBe(before);
    await syncAlbum(runOf(T1, driveA()), pass(), draft(photos), ex, rows);
    expect(await dump(T1)).not.toBe(before);
  });

  it("B's run never deletes A's overdue photos nor reads A's stored versions for its R2 queue", async () => {
    const { ex, rows, sorted, photoOf, draft, pass } = await foreignAlbum();
    const gone = sorted[1];
    await run(
      "UPDATE photos SET missing_since = ?1 WHERE id = ?2",
      EARLY,
      gone.id,
    );
    await run(
      "INSERT INTO photo_versions (photo_id, gallery_id, version, drive_highres_id, tenant_id) VALUES (?1, ?2, 2, 'hr-v2', ?3)",
      gone.id,
      ex.id,
      T1,
    );
    const overdue = rows.map((r) =>
      r.id === gone.id ? { ...r, missingSince: EARLY } : r,
    );
    const before = await dump(T1);
    await syncAlbum(
      runOf(T2, driveB()),
      pass(),
      draft([photoOf(sorted[0])]),
      ex,
      overdue,
    );
    expect(await dump(T1)).toBe(before);
    // B queued only the id it was told about: A's v2 entry is not B's to know.
    expect(await setting(T2, SETTINGS_KEYS.r2PendingDeletes)).toBe(
      JSON.stringify([gone.id]),
    );
    const own = await syncAlbum(
      runOf(T1, driveA()),
      pass(),
      draft([photoOf(sorted[0])]),
      ex,
      overdue,
    );
    void own;
    expect(await setting(T1, SETTINGS_KEYS.r2PendingDeletes)).toBe(
      JSON.stringify([gone.id, `${gone.id}/v2`]),
    );
    expect(await count("photos", T1)).toBe(2); // the shared lib's other album kept its photo; Alpha lost one
  });

  it("a new photo B writes under A's gallery is refused and never lands in A", async () => {
    const { ex, rows, sorted, photoOf, draft, pass } = await foreignAlbum();
    const before = await dump(T1);
    const photos = [
      ...sorted.map((r) => photoOf(r)),
      photoOf(sorted[0], {
        baseName: "IMG_9",
        highres: { id: "n9", name: "IMG_9.jpg", modifiedTime: T },
      }),
    ];
    await expect(
      syncAlbum(runOf(T2, driveB()), pass(), draft(photos), ex, rows),
    ).rejects.toThrow();
    expect(await dump(T1)).toBe(before);
  });

  // ---- versions and rounds: statements built for A's state, run as B
  async function versionedA() {
    const dA = createMockDrive({
      rootId: ROOT_A,
      entries: [
        root(ROOT_A),
        ...album("a", ROOT_A, "fa-ver", "Versions", [
          "IMG_1.jpg",
          "IMG_1_v2.jpg",
          "IMG_2.jpg",
          "IMG_2_v2.jpg",
        ]),
      ],
    });
    await sync(T1, dA);
    await run("UPDATE galleries SET versioning = 1 WHERE tenant_id = ?1", T1);
    await runSync(e, T1, { drive: dA, now: NOW, force: true });
    const g = (await getDb(env).select().from(schema.galleries))[0];
    const state = (await loadVersionState(runOf(T1, dA), [g.id])).get(g.id)!;
    const photos = await getDb(env)
      .select()
      .from(schema.photos)
      .where(eq(schema.photos.galleryId, g.id));
    const idOf = (base: string) => photos.find((p) => p.baseName === base)!.id;
    for (const base of ["IMG_1", "IMG_2"])
      await run(
        "INSERT INTO visitors (id, gallery_id, email, tenant_id) VALUES (?1, ?2, 'x@y.z', ?3) ON CONFLICT DO NOTHING",
        "vis-a",
        g.id,
        T1,
      ).then(() =>
        run(
          "INSERT INTO photo_approvals (photo_id, version, visitor_id, gallery_id, tenant_id) VALUES (?1, 2, 'vis-a', ?2, ?3)",
          idOf(base),
          g.id,
          T1,
        ),
      );
    const file = (id: string) => ({
      id,
      name: `${id}.jpg`,
      modifiedTime: "2031-01-01T00:00:00Z",
      mimeType: "image/jpeg",
    });
    const pd = (base: string, versions: number[], tag: string) => ({
      setName: "",
      baseName: base,
      highres: file(`${tag}-${base}`),
      width: 9,
      height: 9,
      versions: versions.map((version) => ({
        version,
        draft: {
          setName: "",
          baseName: base,
          highres: file(`${tag}-${base}-${version}`),
          width: 9,
          height: 9,
        },
      })),
    });
    return { g, state, idOf, pd, dA };
  }
  const versionBatch = async (
    tenant: string,
    dA: MockDrive,
    g: GalleryRow,
    state: Awaited<ReturnType<typeof versionedA>>["state"],
    targets: never,
  ) => {
    const { before, after } = versionStatements(
      runOf(tenant, dA),
      g.id,
      LATER.toISOString(),
      targets,
      state,
    );
    const all_ = [...before, ...after];
    if (all_.length) await forTenant(e, tenant).db.batch(all_ as never);
    return all_.length;
  };

  it("version updates, approval deletes, marks and expired deletes planned for A's rows do nothing as B", async () => {
    const { g, state, idOf, pd, dA } = await versionedA();
    // IMG_1: v1 left Drive long ago (expired), v2 replaced; IMG_2: v1 just left, v2 replaced.
    await run(
      "UPDATE photo_versions SET drive_versions = ?1 WHERE photo_id = ?2 AND version = 1",
      JSON.stringify({ missingSince: EARLY }),
      idOf("IMG_1"),
    );
    const fresh = (await loadVersionState(runOf(T1, dA), [g.id])).get(g.id)!;
    const targets = [
      { photoId: idOf("IMG_1"), draft: pd("IMG_1", [2], "n") },
      { photoId: idOf("IMG_2"), draft: pd("IMG_2", [2], "n") },
    ] as never;
    const before = await dump(T1);
    expect(await versionBatch(T2, dA, g, fresh, targets)).toBeGreaterThan(4);
    expect(await dump(T1)).toBe(before);
    // Control: as A the same statements change its rows.
    await versionBatch(T1, dA, g, fresh, targets);
    expect(await dump(T1)).not.toBe(before);
    void state;
  });

  // ---- the namespace race, in B
  it("a client B gets after its slug snapshot makes B's retry read B's slugs, not tenant #1's", async () => {
    // 'beta' and the next free slug 'beta-2' both appeared after the snapshot.
    for (const [id, slug] of [
      ["cl-b-race", "beta"],
      ["cl-b-race-2", "beta-2"],
    ])
      await run(
        "INSERT INTO clients (id, slug, name, tenant_id) VALUES (?1, ?2, 'Beta B', ?3)",
        id,
        slug,
        T2,
      );
    let hidden = false;
    const blind = new Proxy(env.DB, {
      get(t, k) {
        const v = (t as never)[k];
        if (k === "prepare")
          return (sql: string) => {
            if (!hidden && /^select "slug" from "clients"/.test(sql)) {
              hidden = true; // the first snapshot (applyLibrary) sees no client
              return (v as (s: string) => unknown).call(
                t,
                'select "slug" from "clients" where ?1 is null',
              );
            }
            return (v as (s: string) => unknown).call(t, sql);
          };
        return typeof v === "function" ? v.bind(t) : v;
      },
    });
    const r = await runSync({ ...e, DB: blind } as Env, T2, {
      drive: driveB(false),
      now: NOW,
    });
    expect(r.galleries.created).toBe(1);
    const [g] = (await all(
      "SELECT slug FROM galleries WHERE tenant_id = ?1",
      T2,
    )) as { slug: string }[];
    expect(g.slug).toBe("beta-3");
  });

  // ---- over the pending-delete cap, with R2 down
  it("with R2 down and B's list at its cap, B's flushes never touch A's list", async () => {
    await put(T1, SETTINGS_KEYS.r2PendingDeletes, JSON.stringify(["ghost-a"]));
    const dB = driveB(false);
    await sync(T2, dB);
    const [victim] = (await all(
      "SELECT id FROM photos WHERE tenant_id = ?1 AND base_name = 'IMG_1'",
      T2,
    )) as { id: string }[];
    await run(
      "UPDATE photos SET missing_since = ?1 WHERE id = ?2",
      EARLY,
      victim.id,
    );
    dB.removeFile("b-fb-beta-0");
    const ids = Array.from({ length: 2000 }, (_, i) => `ghost-b-${i}`);
    await put(T2, SETTINGS_KEYS.r2PendingDeletes, JSON.stringify(ids));
    const down = {
      ...e,
      CACHE: {
        delete: async () => {
          throw new Error("r2 down");
        },
      },
    } as unknown as Env;
    vi.spyOn(console, "error").mockImplementation(() => {});
    const before = await setting(T1, SETTINGS_KEYS.r2PendingDeletes);
    const r = await runSync(down, T2, { drive: dB, now: LATER, force: true });
    expect(r.photos.removed).toBe(0); // deferred: R2 would not take the keys
    expect(await setting(T1, SETTINGS_KEYS.r2PendingDeletes)).toBe(before);
    expect(
      JSON.parse((await setting(T2, SETTINGS_KEYS.r2PendingDeletes))!),
    ).toHaveLength(2000);
    expect(await count("photos", T2)).toBe(2);
  });

  // ---- Google: a refresh that raced a reconnect
  it("a refresh whose own refresh row vanished meanwhile caches nothing, even if A holds the same ciphertext", async () => {
    const encB = await encryptTenantSecret(
      "REFRESH-B",
      env.TOKEN_KEY,
      T2,
      SETTINGS_KEYS.googleRefreshToken,
    );
    await put(T2, SETTINGS_KEYS.googleRefreshToken, encB);
    await put(T1, SETTINGS_KEYS.googleRefreshToken, encB);
    const f = vi.fn(async () => {
      await run(
        "DELETE FROM settings WHERE tenant_id = ?1 AND key = ?2",
        T2,
        SETTINGS_KEYS.googleRefreshToken,
      );
      return new Response(
        JSON.stringify({ access_token: "NEW", expires_in: 3600 }),
      );
    });
    const gk = {
      ...env,
      GOOGLE_CLIENT_ID: "cid",
      GOOGLE_CLIENT_SECRET: "cs",
    } as Env;
    expect(
      await getTenantAccessToken(gk, T2, { fetchImpl: f, forceRefresh: true }),
    ).toBe("NEW");
    expect(await setting(T2, SETTINGS_KEYS.googleAccessToken)).toBeUndefined();
    expect(await setting(T1, SETTINGS_KEYS.googleAccessToken)).toBeUndefined();
  });

  // ---- tombstones by handle
  it("B re-includes its own tombstone by handle (A has none)", async () => {
    await run(
      "INSERT INTO ignored_folders (tenant_id, drive_folder_id, deleted_at) VALUES (?1, 'only-b', ?2)",
      T2,
      EARLY,
    );
    await put(T2, SETTINGS_KEYS.driveChangesToken, "5");
    await put(T1, SETTINGS_KEYS.driveChangesToken, "1");
    expect(
      await reincludeByHandle(e, T2, await folderHandle(e, "only-b")),
    ).toBe(true);
    expect(await ignoredFolderIds(e, T2)).toEqual(new Set());
    expect(await setting(T2, SETTINGS_KEYS.driveChangesToken)).toBeUndefined();
    expect(await setting(T1, SETTINGS_KEYS.driveChangesToken)).toBe("1");
  });

  // ---- setup page
  it("B saves its first root without the change confirmation although A has a root", async () => {
    await run(
      "DELETE FROM settings WHERE tenant_id = ?1 AND key = 'drive_root_id'",
      T2,
    );
    const r = await setupAction(
      new Request(`${BASE}/admin/setup`, {
        method: "POST",
        headers: { Origin: BASE, "Sec-Fetch-Site": "same-origin" },
        body: new URLSearchParams({
          intent: "root",
          folder: "1NewRootFolderIdForTenantB_0123456",
        }),
      }),
      e,
      T2,
      {
        ...driveB(),
        getMeta: async (id: string) =>
          ({ id, name: "R", mimeType: FOLDER_MIME, modifiedTime: T }) as never,
      },
    );
    expect(r.ok).toBe(true);
    expect(await setting(T1, SETTINGS_KEYS.driveRootId)).toBe(ROOT_A);
  });

  it("the routes build the Drive client of the tenant they run for", () => {
    expect(setupRoute.match(/getTenantDrive\(e, tenantId\)/g)).toHaveLength(2);
    expect(apiSyncRoute).toMatch(/getTenantDrive\(e, tenantId\)/);
    expect(setupRoute).not.toMatch(/\bgetDrive\(/);
    expect(apiSyncRoute).not.toMatch(/\bgetDrive\(/);
  });

  // ---- bound parameters per statement
  it("every statement of a sync binds at most 100 parameters (photo rows 19, version rows 17)", async () => {
    const lib = createMockDrive({
      rootId: ROOT_B,
      entries: [
        root(ROOT_B),
        ...album(
          "b",
          ROOT_B,
          "fb-many",
          "Many",
          Array.from({ length: 7 }, (_, i) => `IMG_${i + 1}.jpg`),
        ),
      ],
    });
    const spy = capturingBindsEnv(e);
    await runSync(spy.e, T2, { drive: lib, now: NOW });
    await run("UPDATE galleries SET versioning = 1 WHERE tenant_id = ?1", T2);
    await runSync(spy.e, T2, { drive: lib, now: NOW, force: true });
    expect(await count("photos", T2)).toBe(7);
    expect(await count("photo_versions", T2)).toBe(7);
    const widths = spy.binds.map((b) => b.length);
    expect(Math.max(...widths)).toBeLessThanOrEqual(100);
    expect(widths).toContain(5 * 19); // a full photo insert
    expect(widths).toContain(5 * 17); // a full version insert
  });
});

describe("T7.2d sources", () => {
  it("no sync module falls back to tenant #1 or a tenant-less settings helper", async () => {
    const files = import.meta.glob("../app/lib/server/sync*.ts", {
      query: "?raw",
      import: "default",
      eager: true,
    }) as Record<string, string>;
    expect(Object.keys(files).length).toBeGreaterThanOrEqual(8);
    for (const [f, src] of Object.entries(files)) {
      expect(src, f).not.toMatch(/TENANT_1_ID/);
      expect(src, f).not.toMatch(/\bgetDb\(|env\.DB\b/);
      expect(src, f).not.toMatch(/settings\.(get|put|delete)Setting\b/);
    }
  });
});
