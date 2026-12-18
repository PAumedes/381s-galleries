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
import { TENANT_1_ID } from "../app/lib/constants";
import { createMockDrive } from "../app/lib/server/drive-mock";
import type { MockDrive } from "../app/lib/server/drive-mock";
import { FOLDER_MIME, DriveError } from "../app/lib/server/drive-types";
import type { DriveClient } from "../app/lib/server/drive-types";
import type { MockEntry } from "../app/lib/server/fixtures";
import { GoogleAuthError } from "../app/lib/server/google-auth";
import {
  getTenantDrive,
  resetMockDrive,
} from "../app/lib/server/drive-factory";
import { encryptTenantSecret } from "../app/lib/server/token-crypto";
import { encryptSecret } from "../app/lib/server/crypto";
import { resetCronMemory, runCronTick } from "../app/lib/server/cron-tick";
import type { TickDeps } from "../app/lib/server/cron-tick";
import {
  CRON_CHECK_D1_BUDGET,
  CRON_CHECK_D1_PER_CHECK,
  CRON_CHECK_PHASE_MS,
  CRON_CHECK_TIMEOUT_MS,
  CRON_FETCH_TIMEOUT_MS,
  CRON_CHECK_SUBREQUESTS_BUDGET,
  CRON_TENANTS_MAX,
  CRON_MIN_CHANGE_SYNC_MS,
  CRON_SYNC_D1_TAIL,
  CRON_ERROR_BACKOFF_MS,
  CRON_SAFETY_SYNC_MS,
  CRON_WINDOW,
} from "../app/lib/server/cron-limits";
import { createDriveClient } from "../app/lib/server/drive";
import { d1QueriesPerInvocation } from "../app/lib/server/d1-limits";
import { dispatchScheduled } from "../app/lib/server/scheduled";
import { meterD1 } from "../app/lib/server/d1-meter";
import { observePrepares } from "../app/lib/server/tenant-db";
import { SETTINGS_KEYS } from "../app/lib/server/settings";
import { nowIso } from "../app/db";
import { clearCache } from "./support/cache";
import { migrateDb, resetTables } from "./support/d1";
import {
  fakeWarmDrive,
  photoId,
  variantVersions,
  warmGalleryId,
} from "./support/warm";

/**
 * T7.6 cron fan-out: ONE every-minute tick checks a bounded, rotating window
 * of connected tenants (one Drive "changes" call each), syncs the first
 * tenant with changes (oldest last attempt first), warms one tenant with stale
 * work, and never spends more than the Free 50 D1 queries / 50 subrequests.
 */
const T1 = TENANT_1_ID;
const T2 = "00000000-0000-4000-8000-000000000002";
const T3 = "00000000-0000-4000-8000-000000000003";
const MULTI = {
  ...env,
  DRIVE_MODE: "google",
  TENANT_BASE_DOMAIN: "shots.test",
} as Env;
const LEGACY = { ...env, DRIVE_MODE: "google" } as Env;

const MIN = 60_000;
const START = Date.now();
const real = () => Date.now();
const ago = (ms: number) => nowIso(new Date(real() - ms));
const ahead = (ms: number) => nowIso(new Date(real() + ms));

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
const galleries = async (t: string) =>
  (
    (await all(
      "SELECT COUNT(*) AS n FROM galleries WHERE tenant_id = ?1",
      t,
    )) as { n: number }[]
  )[0].n;
const lastError = async (t: string) => {
  const raw = await setting(t, SETTINGS_KEYS.syncLastError);
  return raw ? (JSON.parse(raw) as { at: string; message: string }) : undefined;
};

const tenantId = (i: number) =>
  `00000000-0000-4000-8000-${String(1000 + i).padStart(12, "0")}`;
async function addTenant(id: string, sub: string) {
  await run(
    "INSERT OR IGNORE INTO tenants (id, subdomain, name, timezone, locale) VALUES (?1, ?2, ?2, 'UTC', 'es')",
    id,
    sub,
  );
}

const SYNC_OK_RESULT = {
  galleries: { created: 0, updated: 0, archived: 0 },
  photos: { added: 0, updated: 0, removed: 0 },
  issues: 0,
  subrequests: 0,
};
const T = "2026-01-01T00:00:00.000Z";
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
const jpg = (id: string, name: string, parentId: string): MockEntry => ({
  id,
  name,
  mimeType: "image/jpeg",
  modifiedTime: T,
  parentId,
  width: 2000,
  height: 1000,
});
/** A Drive tree of one tenant with `albums` albums of one photo each. */
function lib(prefix: string, albums: string[]): MockDrive {
  const root = `root-${prefix}`;
  const entries: MockEntry[] = [folder(root, "root", null)];
  for (const a of albums) {
    entries.push(
      folder(`${prefix}-${a}`, a, root),
      folder(`${prefix}-hr-${a}`, "high-res", `${prefix}-${a}`),
      jpg(`${prefix}-${a}-1`, "IMG_1.jpg", `${prefix}-hr-${a}`),
    );
  }
  return createMockDrive({ rootId: root, entries });
}
const addAlbum = (d: MockDrive, prefix: string, name: string) => {
  const f = d.addFile(`root-${prefix}`, { name, mimeType: FOLDER_MIME });
  const hr = d.addFile(f.id, { name: "high-res", mimeType: FOLDER_MIME });
  d.addFile(hr.id, { name: "IMG_1.jpg" });
};

/** A tenant connected to Google, with a root, and (optionally) a stored changes token. */
async function connect(
  t: string,
  o: {
    root?: string | null;
    token?: string;
    lastOk?: string;
    idle?: boolean;
  } = {},
) {
  await put(t, SETTINGS_KEYS.googleRefreshToken, "enc");
  if (o.root !== null)
    await put(t, SETTINGS_KEYS.driveRootId, o.root ?? `root-${t}`);
  if (o.token !== undefined)
    await put(t, SETTINGS_KEYS.driveChangesToken, o.token);
  if (o.lastOk) await put(t, SETTINGS_KEYS.syncLastOk, o.lastOk);
  if (o.idle) await put(t, SETTINGS_KEYS.warmIdle, ahead(120 * MIN));
}

/** Counts `listChanges` calls of a Drive (`.n`). */
function counted(d: DriveClient) {
  let n = 0;
  const w = {
    ...d,
    listChanges: async (token: string) => {
      n++;
      return d.listChanges(token);
    },
  } as DriveClient & { readonly n: number };
  Object.defineProperty(w, "n", { get: () => n });
  return w;
}

/** SQL seen by the D1 of one tick (every prepared statement is a D1 query). */
function recording(base: Env) {
  const seen: string[] = [];
  const e = observePrepares(base, (q) => void seen.push(q));
  const writes = () =>
    seen.filter((q) => /^\s*(insert|update|delete|replace)/i.test(q));
  return { e, seen, writes };
}

let tickNo = 0;
const deps = (
  drives: Record<string, DriveClient>,
  extra: TickDeps = {},
): TickDeps => ({
  driveFor: (_e, id) => {
    const d = drives[id];
    if (!d) throw new Error("no drive for " + id);
    return d;
  },
  // Each tick is the next minute, so the rotation advances.
  now: new Date(real() + tickNo++ * MIN),
  warm: async () => ({ skipped: "idle" }),
  ...extra,
});

beforeAll(async () => {
  await migrateDb();
  await addTenant(T2, "dos");
  await addTenant(T3, "tres");
});

beforeEach(async () => {
  resetCronMemory();
  resetMockDrive();
  tickNo = 0;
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
  await run("DELETE FROM tenants WHERE id NOT IN (?1, ?2, ?3)", T1, T2, T3);
  await clearCache();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("T7.6 idle ticks cost nothing", () => {
  it("three connected tenants with nothing new: 1 Drive check each, 0 writes, 2 D1 queries", async () => {
    const dA = counted(lib("a", ["Alpha"]));
    const dB = counted(lib("b", ["Beta"]));
    const dC = counted(lib("c", ["Gamma"]));
    for (const [t, root] of [
      [T1, "root-a"],
      [T2, "root-b"],
      [T3, "root-c"],
    ] as const)
      await connect(t, { root, token: "1", lastOk: ago(3 * MIN), idle: true });
    const { e, seen, writes } = recording(MULTI);
    await runCronTick(e, deps({ [T1]: dA, [T2]: dB, [T3]: dC }));
    expect([dA.n, dB.n, dC.n]).toEqual([1, 1, 1]);
    expect(writes()).toEqual([]);
    expect(seen.length).toBe(2); // tenant list + the one bulk state read
  });

  it("a hundred idle ticks write nothing", async () => {
    const d = counted(lib("a", ["Alpha"]));
    await connect(T2, {
      root: "root-a",
      token: "1",
      lastOk: ago(3 * MIN),
      idle: true,
    });
    const { e, writes } = recording(MULTI);
    for (let i = 0; i < 100; i++)
      await runCronTick(
        e,
        deps({ [T2]: d }, { now: new Date(real() + i * 5_000) }),
      );
    expect(writes()).toEqual([]);
  });
});

describe("T7.6 a new album shows within a tick", () => {
  it("first tick syncs a never-synced tenant, a later change is synced by the very next tick", async () => {
    const dB = lib("b", ["Beta"]);
    await connect(T2, { root: "root-b" });
    await runCronTick(MULTI, deps({ [T2]: dB }));
    expect(await galleries(T2)).toBe(1);
    expect(await setting(T2, SETTINGS_KEYS.driveChangesToken)).toBeDefined();
    addAlbum(dB, "b", "Brand New");
    // Past the minimum interval between change-triggered syncs.
    await runCronTick(
      MULTI,
      deps({ [T2]: dB }, { now: new Date(real() + 3 * MIN) }),
    );
    expect(await galleries(T2)).toBe(2);
  });

  it("only the tenant whose Drive changed is synced; the others' rows are untouched", async () => {
    const dA = lib("a", ["Alpha"]);
    const dB = lib("b", ["Beta"]);
    await connect(T1, { root: "root-a" });
    await connect(T2, { root: "root-b" });
    await runCronTick(MULTI, deps({ [T1]: dA, [T2]: dB }));
    await runCronTick(MULTI, deps({ [T1]: dA, [T2]: dB }));
    const before = JSON.stringify(
      await all("SELECT * FROM galleries WHERE tenant_id = ?1", T1),
    );
    const lastOkA = await setting(T1, SETTINGS_KEYS.syncLastOk);
    addAlbum(dB, "b", "More");
    await runCronTick(MULTI, deps({ [T1]: dA, [T2]: dB }));
    expect(await galleries(T2)).toBe(2); // Beta + More
    expect(
      JSON.stringify(
        await all("SELECT * FROM galleries WHERE tenant_id = ?1", T1),
      ),
    ).toBe(before);
    expect(await setting(T1, SETTINGS_KEYS.syncLastOk)).toBe(lastOkA);
  });

  it("a stale/invalid token (Drive 400) means rescan, like detectChanges", async () => {
    const dB = lib("b", ["Beta"]);
    await connect(T2, {
      root: "root-b",
      token: "garbage",
      lastOk: ago(3 * MIN),
    });
    await runCronTick(MULTI, deps({ [T2]: dB }));
    expect(await galleries(T2)).toBe(1);
  });
});

describe("T7.6 one sync per tick, oldest first", () => {
  it("syncs the tenant with the oldest last sync first, the other one next tick", async () => {
    const dA = lib("a", ["Alpha"]);
    const dB = lib("b", ["Beta"]);
    await connect(T1, { root: "root-a", token: "0", lastOk: ago(3 * MIN) });
    await connect(T2, { root: "root-b", token: "0", lastOk: ago(2 * MIN) });
    await runCronTick(MULTI, deps({ [T1]: dA, [T2]: dB }));
    expect(await galleries(T1)).toBe(1);
    expect(await galleries(T2)).toBe(0);
    await runCronTick(MULTI, deps({ [T1]: dA, [T2]: dB }));
    expect(await galleries(T2)).toBe(1);
  });

  it("skips (without a Drive call) a tenant whose sync lock is held", async () => {
    const dA = counted(lib("a", ["Alpha"]));
    const dB = counted(lib("b", ["Beta"]));
    await connect(T1, { root: "root-a", token: "0", lastOk: ago(2 * MIN) });
    await connect(T2, { root: "root-b", token: "0", lastOk: ago(5 * MIN) });
    await put(T2, SETTINGS_KEYS.syncLock, `${ahead(4 * MIN)}|someone`);
    await runCronTick(MULTI, deps({ [T1]: dA, [T2]: dB }));
    expect(dB.n).toBe(0);
    expect(await galleries(T2)).toBe(0);
    expect(await galleries(T1)).toBe(1);
    expect(await setting(T2, SETTINGS_KEYS.syncLock)).toContain("someone");
  });

  it("an expired lock does not block", async () => {
    const dB = lib("b", ["Beta"]);
    await connect(T2, { root: "root-b", token: "0", lastOk: ago(3 * MIN) });
    await put(T2, SETTINGS_KEYS.syncLock, `${ago(3 * MIN)}|dead`);
    await runCronTick(MULTI, deps({ [T2]: dB }));
    expect(await galleries(T2)).toBe(1);
  });
});

describe("T7.6 safety net (grace periods mature without Drive changes)", () => {
  it("a quiet tenant is fully synced once its last attempt is older than the safety interval", async () => {
    const dB = lib("b", ["Beta"]);
    await connect(T2, {
      root: "root-b",
      token: "1",
      lastOk: ago(CRON_SAFETY_SYNC_MS + MIN),
    });
    const before = await setting(T2, SETTINGS_KEYS.syncLastOk);
    await runCronTick(MULTI, deps({ [T2]: dB }));
    expect(await setting(T2, SETTINGS_KEYS.syncLastOk)).not.toBe(before);
  });

  it("a recently synced quiet tenant is not synced", async () => {
    const dB = lib("b", ["Beta"]);
    const lastOk = ago(5 * MIN);
    await connect(T2, { root: "root-b", token: "1", lastOk, idle: true });
    await runCronTick(MULTI, deps({ [T2]: dB }));
    expect(await setting(T2, SETTINGS_KEYS.syncLastOk)).toBe(lastOk);
  });

  it("no root folder: no Drive call and no write until the safety interval, then the known error", async () => {
    const dC = counted(lib("c", ["Gamma"]));
    await connect(T3, { root: null, lastOk: ago(3 * MIN), idle: true });
    const r1 = recording(MULTI);
    await runCronTick(r1.e, deps({ [T3]: dC }));
    expect(dC.n).toBe(0);
    expect(r1.writes()).toEqual([]);
    await put(T3, SETTINGS_KEYS.syncLastOk, ago(CRON_SAFETY_SYNC_MS + MIN));
    await runCronTick(MULTI, deps({ [T3]: dC }));
    expect((await lastError(T3))?.message).toContain("no root");
    expect(await lastError(T2)).toBeUndefined();
  });
});

describe("T7.6 one tenant's failure never blocks or leaks to the others", () => {
  const failing = (err: unknown): DriveClient => ({
    ...lib("x", ["X"]),
    listChanges: async () => {
      throw err;
    },
  });

  it("Drive 403 on A's check: recorded under A only (no ids), B is still synced, the tick resolves", async () => {
    await connect(T1, { root: "root-a", token: "1", lastOk: ago(3 * MIN) });
    await connect(T2, { root: "root-b", token: "0", lastOk: ago(3 * MIN) });
    await connect(T3, {
      root: "root-c",
      token: "1",
      lastOk: ago(3 * MIN),
      idle: true,
    });
    const dB = lib("b", ["Beta"]);
    const err = new DriveError(403, "quota", "secret-folder-id-123");
    await runCronTick(
      MULTI,
      deps({ [T1]: failing(err), [T2]: dB, [T3]: lib("c", ["G"]) }),
    );
    const eA = await lastError(T1);
    expect(eA?.message).toMatch(/403/);
    expect(JSON.stringify(eA)).not.toContain("secret-folder-id-123");
    expect(await lastError(T2)).toBeUndefined();
    expect(await lastError(T3)).toBeUndefined();
    expect(await galleries(T2)).toBe(1);
  });

  it("reconnect_required is recorded for that tenant and backs off (no Drive call for a few minutes)", async () => {
    let calls = 0;
    const broken: DriveClient = {
      ...lib("x", ["X"]),
      listChanges: async () => {
        calls++;
        throw new GoogleAuthError("reconnect_required");
      },
    };
    await connect(T1, {
      root: "root-a",
      token: "1",
      lastOk: ago(3 * MIN),
      idle: true,
    });
    await runCronTick(MULTI, deps({ [T1]: broken }));
    expect(calls).toBe(1);
    expect((await lastError(T1))?.message).toMatch(/reconnect/i);
    await runCronTick(MULTI, deps({ [T1]: broken }));
    expect(calls).toBe(1);
    // Past the back-off it is tried again.
    await put(
      T1,
      SETTINGS_KEYS.syncLastError,
      JSON.stringify({ at: ago(CRON_ERROR_BACKOFF_MS + MIN), message: "old" }),
    );
    await runCronTick(MULTI, deps({ [T1]: broken }));
    expect(calls).toBe(2);
  });

  it("a persistent failure writes at most one row per back-off window, never one per tick", async () => {
    const broken: DriveClient = {
      ...lib("x", ["X"]),
      listChanges: async () => {
        throw new GoogleAuthError("reconnect_required");
      },
    };
    await connect(T1, {
      root: "root-a",
      token: "1",
      lastOk: ago(3 * MIN),
      idle: true,
    });
    const { e, writes } = recording(MULTI);
    for (let i = 0; i < 4; i++) await runCronTick(e, deps({ [T1]: broken }));
    expect(writes().length).toBe(1);
  });

  it("a sync that throws for A (D1 or Drive error) does not stop B's sync in the same tick; A is recorded", async () => {
    const dA = lib("a", ["Alpha"]);
    const dB = lib("b", ["Beta"]);
    const boomA: DriveClient = {
      ...dA,
      listChildrenMany: async () => {
        throw new DriveError(500, "boom", "detail-with-id-777");
      },
    };
    await connect(T1, { root: "root-a" });
    // Never attempted (A) waits longer than a tenant synced long ago (B): A goes first.
    await connect(T2, { root: "root-b", lastOk: ago(30 * MIN) });
    await runCronTick(MULTI, deps({ [T1]: boomA, [T2]: dB }));
    expect(await galleries(T2)).toBe(1);
    expect(await galleries(T1)).toBe(0);
    const eA = await lastError(T1);
    expect(eA?.message).toBe("sync failed");
    expect(JSON.stringify(eA)).not.toContain("777");
    expect(await lastError(T2)).toBeUndefined();
    // The failed tenant's lock is released.
    expect(await setting(T1, SETTINGS_KEYS.syncLock)).toBeUndefined();
  });

  it("a sync that returns 'locked' falls through to the next tenant with changes", async () => {
    const syncs: string[] = [];
    await connect(T1, { root: "root-a", token: "0", lastOk: ago(5 * MIN) });
    await connect(T2, { root: "root-b", token: "0", lastOk: ago(3 * MIN) });
    await runCronTick(
      MULTI,
      deps(
        { [T1]: lib("a", ["A"]), [T2]: lib("b", ["B"]) },
        {
          sync: async (_e, id) => {
            syncs.push(id);
            return id === T1
              ? {
                  galleries: { created: 0, updated: 0, archived: 0 },
                  photos: { added: 0, updated: 0, removed: 0 },
                  issues: 0,
                  subrequests: 0,
                  skipped: "locked",
                }
              : {
                  galleries: { created: 1, updated: 0, archived: 0 },
                  photos: { added: 0, updated: 0, removed: 0 },
                  issues: 0,
                  subrequests: 0,
                };
          },
        },
      ),
    );
    expect(syncs).toEqual([T1, T2]);
  });

  it("legacy single-tenant mode still fails the cron run when the sync fails (as before)", async () => {
    const dA = lib("a", ["Alpha"]);
    const boomA: DriveClient = {
      ...dA,
      listChildrenMany: async () => {
        throw new DriveError(500, "boom");
      },
    };
    await connect(T1, { root: "root-a" });
    await expect(runCronTick(LEGACY, deps({ [T1]: boomA }))).rejects.toThrow();
    expect((await lastError(T1))?.message).toBe("sync failed");
  });
});

describe("T7.6 legacy single-tenant mode (TENANT_BASE_DOMAIN unset)", () => {
  it("only tenant #1 is considered: another tenant's Drive is never touched and no tenant list is queried", async () => {
    const dA = counted(lib("a", ["Alpha"]));
    const dB = counted(lib("b", ["Beta"]));
    await connect(T1, {
      root: "root-a",
      token: "1",
      lastOk: ago(3 * MIN),
      idle: true,
    });
    await connect(T2, { root: "root-b", token: "0", lastOk: ago(3 * MIN) });
    const { e, seen } = recording(LEGACY);
    await runCronTick(e, deps({ [T1]: dA, [T2]: dB }));
    expect(dA.n).toBe(1);
    expect(dB.n).toBe(0);
    expect(await galleries(T2)).toBe(0);
    expect(seen.some((q) => /from "?tenants"?/i.test(q))).toBe(false);
    expect(seen.length).toBe(1);
  });

  it("tenant #1 keeps the 15-minute full sync (side effects: lock, last ok stamp, warm idle dropped only on changes)", async () => {
    const dA = lib("a", ["Alpha"]);
    await connect(T1, { root: "root-a" });
    await runCronTick(LEGACY, deps({ [T1]: dA }));
    expect(await galleries(T1)).toBe(1);
    expect(await setting(T1, SETTINGS_KEYS.syncLastOk)).toBeDefined();
    expect(await setting(T1, SETTINGS_KEYS.syncLastError)).toBeUndefined();
    expect(await setting(T1, SETTINGS_KEYS.syncLock)).toBeUndefined();
  });

  it("the sync keeps its default Drive budget of 45 when the check cost 1", async () => {
    let budget = 0;
    await connect(T1, { root: "root-a", token: "0", lastOk: ago(3 * MIN) });
    await runCronTick(
      LEGACY,
      deps(
        { [T1]: counted(lib("a", ["A"])) },
        {
          sync: async (_e, _id, _d, run) => {
            budget = run.budget;
            return {
              galleries: { created: 0, updated: 0, archived: 0 },
              photos: { added: 0, updated: 0, removed: 0 },
              issues: 0,
              subrequests: 0,
            };
          },
        },
      ),
    );
    expect(budget).toBe(45);
  });
});

describe("T7.6 rotation and fairness", () => {
  const N = 25;
  async function seedMany(lastOk = ahead(10 * 24 * 60 * MIN)) {
    const ids: string[] = [];
    for (let i = 0; i < N; i++) {
      const id = tenantId(i);
      await addTenant(id, `t${i}`);
      await connect(id, { root: `root-${i}`, token: "1", lastOk });
      ids.push(id);
    }
    return ids;
  }

  it("checks at most CRON_WINDOW tenants per tick and every tenant at least every ceil(N/window) ticks", async () => {
    const ids = await seedMany();
    const checks = new Map<string, number[]>(ids.map((i) => [i, []]));
    let tick = 0;
    const drives = Object.fromEntries(
      ids.map((id) => [
        id,
        {
          ...lib("q", ["Q"]),
          listChanges: async () => {
            checks.get(id)!.push(tick);
            return { changed: false, newStartPageToken: "1" };
          },
        } as DriveClient,
      ]),
    );
    const per: number[] = [];
    for (tick = 0; tick < 60; tick++) {
      const before = [...checks.values()].reduce((s, a) => s + a.length, 0);
      await runCronTick(
        MULTI,
        deps(drives, { now: new Date(START + tick * MIN) }),
      );
      per.push([...checks.values()].reduce((s, a) => s + a.length, 0) - before);
    }
    expect(Math.max(...per)).toBeLessThanOrEqual(CRON_WINDOW);
    const gap = Math.ceil(N / CRON_WINDOW);
    for (const [id, at] of checks) {
      expect(at.length, id).toBeGreaterThan(0);
      for (let i = 1; i < at.length; i++)
        expect(at[i] - at[i - 1], id).toBeLessThanOrEqual(gap);
      expect(at[0]).toBeLessThan(gap);
    }
  });

  it("with every tenant always changed, every tenant is synced: no starvation (oldest last sync first)", async () => {
    const ids = await seedMany(ago(3 * MIN));
    const synced = new Map<string, number>(ids.map((i) => [i, 0]));
    const drives = Object.fromEntries(
      ids.map((id) => [
        id,
        {
          ...lib("q", ["Q"]),
          listChanges: async () => ({ changed: true, newStartPageToken: "9" }),
        } as DriveClient,
      ]),
    );
    const base = START;
    for (let tick = 0; tick < 100; tick++) {
      const now = new Date(base + tick * MIN);
      let ran = 0;
      await runCronTick(
        MULTI,
        deps(drives, {
          now,
          sync: async (e, id) => {
            ran++;
            synced.set(id, synced.get(id)! + 1);
            await put(id, SETTINGS_KEYS.syncLastOk, nowIso(now));
            return {
              galleries: { created: 0, updated: 0, archived: 0 },
              photos: { added: 0, updated: 0, removed: 0 },
              issues: 0,
              subrequests: 0,
            };
          },
        }),
      );
      expect(ran).toBeLessThanOrEqual(1);
    }
    const counts = [...synced.values()];
    expect(Math.min(...counts)).toBeGreaterThanOrEqual(3);
    expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(2);
  });

  it("more tenants than the list bound degrade gracefully instead of failing", async () => {
    const ids = await seedMany();
    await run(
      "UPDATE settings SET value = ?1 WHERE key = 'sync_last_ok'",
      ago(3 * MIN),
    );
    const drives = Object.fromEntries(
      ids.map((id) => [id, counted(lib("q", ["Q"]))]),
    );
    await runCronTick(MULTI, deps(drives));
    const used = Object.values(drives).filter((d) => d.n > 0).length;
    expect(used).toBeLessThanOrEqual(CRON_WINDOW);
    expect(used).toBeGreaterThan(0);
  });
});

describe("T7.6 warm: one tenant per tick, idle tenants cost nothing", () => {
  async function many(n: number, idle: number[] = [], locked: number[] = []) {
    const ids: string[] = [];
    for (let i = 0; i < n; i++) {
      const id = tenantId(i);
      await addTenant(id, `w${i}`);
      await connect(id, {
        root: `root-${i}`,
        token: "1",
        lastOk: ahead(10 * 24 * 60 * MIN),
        idle: idle.includes(i),
      });
      if (locked.includes(i))
        await put(id, SETTINGS_KEYS.warmLock, `${ahead(120 * MIN)}|x`);
      ids.push(id);
    }
    const drives = Object.fromEntries(
      ids.map((id) => [id, lib("q", ["Q"])] as const),
    );
    return { ids, drives };
  }

  it("never picks an idle or warm-locked tenant, at most one per tick, every busy tenant gets turns", async () => {
    const { ids, drives } = await many(5, [1, 3], [4]);
    const picked: string[] = [];
    for (let i = 0; i < 30; i++) {
      let n = 0;
      await runCronTick(
        MULTI,
        deps(drives, {
          now: new Date(START + i * MIN),
          warm: async (_e, id) => {
            n++;
            picked.push(id);
            return { stale: 1 };
          },
        }),
      );
      expect(n).toBeLessThanOrEqual(1);
    }
    expect(new Set(picked)).toEqual(new Set([ids[0], ids[2]]));
    const c = (id: string) => picked.filter((p) => p === id).length;
    expect(c(ids[0])).toBeGreaterThanOrEqual(10);
    expect(c(ids[2])).toBeGreaterThanOrEqual(10);
  });

  it("a candidate that is skipped (locked, sync running) does not use up the tick: the next one is tried", async () => {
    const { ids, drives } = await many(3);
    const tried: string[] = [];
    await runCronTick(
      MULTI,
      deps(drives, {
        warm: async (_e, id) => {
          tried.push(id);
          return tried.length === 1 ? { skipped: "locked" } : { stale: 0 };
        },
      }),
    );
    expect(tried).toHaveLength(2);
    expect(new Set(tried).size).toBe(2);
    expect(ids).toEqual(expect.arrayContaining(tried));
  });

  it("a warm that throws for one tenant is isolated: the tick resolves (multi) and the next tick warms others", async () => {
    const { ids, drives } = await many(2);
    const picked: string[] = [];
    for (let i = 0; i < 4; i++)
      await runCronTick(
        MULTI,
        deps(drives, {
          now: new Date(START + i * MIN),
          warm: async (_e, id) => {
            picked.push(id);
            if (id === ids[0]) throw new Error("boom tenant-0-secret");
            return { stale: 1 };
          },
        }),
      );
    expect(new Set(picked)).toEqual(new Set(ids));
  });

  it("warms the real tenant with stale photos with its own Drive; the idle one is not touched", async () => {
    // Tenant #1 has an un-cached photo; tenant 2 is idle with a stale photo of its own.
    const g1 = warmGalleryId(1);
    const g2 = warmGalleryId(2, "b");
    for (const [t, g] of [
      [T1, g1],
      [T2, g2],
    ] as const) {
      await run(
        "INSERT INTO galleries (id, drive_folder_id, slug, title, status, tenant_id) VALUES (?1, ?2, ?3, 'T', 'published', ?4)",
        g,
        "folder-" + g,
        "s-" + g.slice(-3),
        t,
      );
      const id = photoId(g, 0);
      await run(
        "INSERT INTO photos (id, gallery_id, set_name, base_name, drive_highres_id, drive_web_id, drive_thumb_id, variant_versions, width, height, sort, tenant_id) VALUES (?1, ?2, '', ?1, ?3, ?4, ?5, ?6, 300, 200, 0, ?7)",
        id,
        g,
        `HI-${id}`,
        `WEB-${id}`,
        `TH-${id}`,
        variantVersions(),
        t,
      );
    }
    await connect(T1, { root: "root-a", token: "1", lastOk: ago(3 * MIN) });
    await connect(T2, {
      root: "root-b",
      token: "1",
      lastOk: ago(3 * MIN),
      idle: true,
    });
    const w1 = fakeWarmDrive();
    const w2 = fakeWarmDrive();
    const base = (d: DriveClient): DriveClient => ({
      ...d,
      listChanges: async () => ({ changed: false, newStartPageToken: "1" }),
    });
    const real2 = deps(
      { [T1]: base(w1.drive), [T2]: base(w2.drive) },
      { warm: undefined },
    );
    delete real2.warm;
    await runCronTick(MULTI, real2);
    expect(w1.calls.length).toBeGreaterThan(0);
    expect(w2.calls).toEqual([]);
    expect(await setting(T2, SETTINGS_KEYS.warmLock)).toBeUndefined();
    expect(await setting(T1, SETTINGS_KEYS.warmLock)).toBeUndefined();
    expect(w1.calls.every((c) => c.includes(photoId(g1, 0)))).toBe(true);
  });
});

describe("T7.6 budgets: 50 D1 queries and 50 subrequests per invocation", () => {
  const SYNC_OK = {
    galleries: { created: 0, updated: 0, archived: 0 },
    photos: { added: 0, updated: 0, removed: 0 },
    issues: 0,
    subrequests: 0,
  };

  it("worst case with 60 connected tenants, all changed, real sync: <= 50 queries and <= 50 subrequests per tick", async () => {
    const drives: Record<string, MockDrive> = {};
    for (let i = 0; i < 60; i++) {
      const id = tenantId(i);
      await addTenant(id, `b${i}`);
      await connect(id, {
        root: `root-p${i}`,
        token: "0",
        lastOk: ago(3 * MIN),
      });
      drives[id] = lib(`p${i}`, ["One", "Two"]);
    }
    const meter = meterD1(MULTI);
    let worst = 0;
    for (let i = 0; i < 6; i++) {
      const used0 = meter.used();
      const subs0 = Object.values(drives).reduce(
        (s, d) => s + d.subrequests(),
        0,
      );
      await runCronTick(
        meter.env,
        deps(drives, {
          warm: async (_e, _id, _d, o) => {
            // What the warm is allowed to spend must fit what is left.
            expect(o.d1Reserved + 5).toBeLessThanOrEqual(50);
            expect(o.driveBudget).toBeLessThanOrEqual(50);
            return { skipped: "idle" };
          },
        }),
      );
      const subs =
        Object.values(drives).reduce((s, d) => s + d.subrequests(), 0) - subs0;
      expect(meter.used() - used0).toBeLessThanOrEqual(50);
      expect(subs).toBeLessThanOrEqual(50);
      worst = Math.max(worst, meter.used() - used0);
    }
    expect(worst).toBeGreaterThan(0);
  });

  it("checks stop at the check budgets even when every check costs a token refresh (2 subrequests)", async () => {
    const ids: string[] = [];
    let subs = 0;
    for (let i = 0; i < 30; i++) {
      const id = tenantId(i);
      await addTenant(id, `c${i}`);
      await connect(id, {
        root: `root-${i}`,
        token: "1",
        lastOk: ago(3 * MIN),
        idle: true,
      });
      ids.push(id);
    }
    let checks = 0;
    const drive: DriveClient = {
      ...lib("q", ["Q"]),
      subrequests: () => subs,
      listChanges: async () => {
        subs += 2;
        checks++;
        return { changed: false, newStartPageToken: "1" };
      },
    };
    const meter = meterD1(MULTI);
    await runCronTick(
      meter.env,
      deps(Object.fromEntries(ids.map((i) => [i, drive]))),
    );
    expect(subs).toBeLessThanOrEqual(CRON_CHECK_SUBREQUESTS_BUDGET);
    expect(checks).toBeGreaterThan(0);
    expect(meter.used()).toBeLessThanOrEqual(CRON_CHECK_D1_BUDGET + 2);
  });

  it("under a tight check budget no tenant is starved: the checks start at a different tenant each minute", async () => {
    const ids: string[] = [];
    const checked = new Set<string>();
    for (let i = 0; i < 20; i++) {
      const id = tenantId(i);
      await addTenant(id, `s${i}`);
      await connect(id, {
        root: `root-${i}`,
        token: "1",
        lastOk: ahead(10 * 24 * 60 * MIN),
        idle: true,
      });
      ids.push(id);
    }
    let subs = 0;
    const drive = (id: string): DriveClient => ({
      ...lib("q", ["Q"]),
      subrequests: () => subs,
      listChanges: async () => {
        subs += 2;
        checked.add(id);
        return { changed: false, newStartPageToken: "1" };
      },
    });
    const drives = Object.fromEntries(ids.map((i) => [i, drive(i)]));
    for (let i = 0; i < 12; i++)
      await runCronTick(
        MULTI,
        deps(drives, { now: new Date(START + i * MIN) }),
      );
    expect(checked.size).toBe(ids.length);
  });

  it("checks that make D1 queries of their own (a token refresh) stop at the check D1 budget", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 10; i++) {
      const id = tenantId(i);
      await addTenant(id, `d${i}`);
      await connect(id, {
        root: `root-${i}`,
        token: "1",
        lastOk: ahead(10 * 24 * 60 * MIN),
        idle: true,
      });
      ids.push(id);
    }
    let checks = 0;
    const meter = meterD1(MULTI);
    await runCronTick(meter.env, {
      now: new Date(START),
      warm: async () => ({ skipped: "idle" }),
      driveFor: (e) => ({
        ...lib("q", ["Q"]),
        listChanges: async () => {
          checks++;
          // As an OAuth refresh does: several D1 queries inside one check.
          for (let i = 0; i < CRON_CHECK_D1_PER_CHECK; i++)
            await e.DB.prepare("SELECT 1").first();
          return { changed: false, newStartPageToken: "1" };
        },
      }),
    });
    expect(checks).toBeGreaterThan(1);
    expect(meter.used() - 2).toBeLessThanOrEqual(CRON_CHECK_D1_BUDGET);
  });

  it("the sync budget is what the checks left of the 50 subrequests", async () => {
    let subs = 0;
    for (let i = 0; i < 8; i++) {
      const id = tenantId(i);
      await addTenant(id, `e${i}`);
      await connect(id, {
        root: `root-${i}`,
        token: i === 0 ? "0" : "1",
        lastOk: ago(3 * MIN),
        idle: true,
      });
    }
    let budget = 0;
    let atSync = 0;
    const drive: DriveClient = {
      ...lib("q", ["Q"]),
      subrequests: () => subs,
      listChanges: async (t) => {
        subs += 2;
        return { changed: t === "0", newStartPageToken: "1" };
      },
    };
    await runCronTick(MULTI, {
      now: new Date(START),
      driveFor: () => drive,
      warm: async () => ({ skipped: "idle" }),
      sync: async (_e, _id, _d, run) => {
        budget = run.budget;
        atSync = subs;
        return { ...SYNC_OK_RESULT };
      },
    });
    expect(atSync).toBeGreaterThan(2);
    expect(budget).toBe(50 - atSync - 1);
  });

  it("a tenant without a changes token that already had an attempt is left to the safety net", async () => {
    const d = counted(lib("b", ["Beta"]));
    await connect(T2, { root: "root-b", lastOk: ago(3 * MIN), idle: true });
    const { e, writes } = recording(MULTI);
    await runCronTick(e, deps({ [T2]: d }));
    expect(d.n).toBe(0);
    expect(writes()).toEqual([]);
    expect(await galleries(T2)).toBe(0);
  });

  it("a real check with an expired access token (OAuth refresh + changes call) fits CRON_CHECK_D1_PER_CHECK and 2 subrequests", async () => {
    const enc = await encryptTenantSecret(
      "REFRESH-B",
      env.TOKEN_KEY,
      T2,
      SETTINGS_KEYS.googleRefreshToken,
    );
    await put(T2, SETTINGS_KEYS.googleRefreshToken, enc);
    await put(T2, SETTINGS_KEYS.driveRootId, "root-b");
    await put(T2, SETTINGS_KEYS.driveChangesToken, "tok");
    await put(T2, SETTINGS_KEYS.syncLastOk, ago(3 * MIN));
    await put(T2, SETTINGS_KEYS.warmIdle, ahead(120 * MIN));
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input instanceof Request ? input.url : input);
        return url.includes("oauth2")
          ? new Response(
              JSON.stringify({ access_token: "A", expires_in: 3600 }),
            )
          : new Response(
              JSON.stringify({ changes: [], newStartPageToken: "tok2" }),
              { headers: { "Content-Type": "application/json" } },
            );
      }),
    );
    const meter = meterD1(MULTI);
    let drive: DriveClient | undefined;
    await runCronTick(meter.env, {
      now: new Date(),
      warm: async () => ({ skipped: "idle" }),
      driveFor: (e, id) => (drive = getTenantDrive(e, id)),
    });
    expect(drive?.subrequests()).toBe(2);
    expect(meter.used() - 2).toBeLessThanOrEqual(CRON_CHECK_D1_PER_CHECK);
  });

  it("the sync gets the Drive subrequests the checks left; the warm only what is left after the sync", async () => {
    await connect(T1, { root: "root-a", token: "0", lastOk: ago(3 * MIN) });
    let syncBudget = 0;
    let warmOpts: { d1Reserved: number; driveBudget: number } | undefined;
    const d = lib("a", ["A"]);
    await runCronTick(
      MULTI,
      deps(
        { [T1]: d },
        {
          sync: async (_e, _id, _d, run) => {
            syncBudget = run.budget;
            return {
              ...SYNC_OK,
              photos: { added: 1, updated: 0, removed: 0 },
              subrequests: 30,
            };
          },
          warm: async (_e, _id, _d, o) => {
            warmOpts = o;
            return { skipped: "idle" };
          },
        },
      ),
    );
    expect(syncBudget).toBeLessThanOrEqual(45);
    expect(syncBudget).toBeGreaterThan(30);
    // Sync reported 30 subrequests: warm may use at most 50 - 5 safety - 30 - the check.
    expect(warmOpts === undefined || warmOpts.driveBudget <= 50 - 5 - 30).toBe(
      true,
    );
  });

  it("a warm is not started when too little of the invocation is left", async () => {
    await connect(T1, { root: "root-a", token: "0", lastOk: ago(3 * MIN) });
    let warmed = 0;
    await runCronTick(
      MULTI,
      deps(
        { [T1]: lib("a", ["A"]) },
        {
          sync: async () => ({ ...SYNC_OK, subrequests: 44 }),
          warm: async () => {
            warmed++;
            return { stale: 1 };
          },
        },
      ),
    );
    expect(warmed).toBe(0);
  });
});

describe("T7.6 D1 write budget (free plan: 100k row writes/day for the account)", () => {
  it("a quiet safety sync is 3 write statements (lock take, last-ok stamp, lock release), an idle warm scan 3 per 5 minutes", async () => {
    const dB = lib("b", ["Beta"]);
    await connect(T2, {
      root: "root-b",
      token: "1",
      lastOk: ago(CRON_SAFETY_SYNC_MS + MIN),
      idle: true,
    });
    const first = recording(MULTI);
    await runCronTick(first.e, deps({ [T2]: dB }));
    const kinds = first.writes();
    expect(kinds.length).toBeLessThanOrEqual(4); // lock, (error clear is a no-op delete), stamp, release
    // Worst case per tenant and day, idle library: safety syncs + warm idle markers.
    const perDay =
      Math.ceil((24 * 60 * MIN) / CRON_SAFETY_SYNC_MS) * 3 +
      ((24 * 60) / 5) * 3;
    expect(perDay).toBeLessThan(1400);
    expect(5 * perDay).toBeLessThan(7000); // 5 tenants: well under 100k/day
  });
});

describe("T7.6 adversary round", () => {
  /** An album tree big enough to need more than the Free 50 D1 queries. */
  const bigLib = (prefix: string, n: number) =>
    lib(
      prefix,
      Array.from({ length: n }, (_, i) => `Album ${i}`),
    );

  describe("sync D1 allowance", () => {
    it("the sync gets what the tick has not spent: the Free 50 minus the tail minus its own reads", async () => {
      await connect(T1, { root: "root-a" });
      let seen: { used(): number; budget: number } | undefined;
      let usedAtStart = 0;
      const meter = meterD1(LEGACY);
      await runCronTick(meter.env, {
        ...deps({ [T1]: lib("a", ["A"]) }),
        sync: async (_e, _id, _d, run) => {
          seen = run.d1;
          usedAtStart = run.d1.used();
          return { ...SYNC_OK_RESULT };
        },
      });
      expect(seen?.budget).toBe(50 - CRON_SYNC_D1_TAIL);
      expect(usedAtStart).toBe(1); // the one state read
    });

    it("a sync that runs out of allowance because the tick spent queries stops cleanly: no error, no backoff, still within 50", async () => {
      // Two checks of 6 D1 queries each (refreshes) leave too little for a 12-album sync.
      await connect(T1, { root: "root-big", token: "1", lastOk: ago(3 * MIN) });
      await connect(T2, { root: "root-b", token: "1", lastOk: ago(3 * MIN) });
      await put(T1, SETTINGS_KEYS.driveChangesToken, "0");
      const big = bigLib("big", 12);
      const meter = meterD1(MULTI);
      await runCronTick(meter.env, {
        now: new Date(),
        warm: async () => ({ skipped: "idle" }),
        driveFor: (e, id) => {
          // The queries must go through the metered env of the tick.
          const d = id === T1 ? big : lib("b", ["B"]);
          return {
            ...d,
            listChanges: async () => {
              for (let i = 0; i < CRON_CHECK_D1_PER_CHECK; i++)
                await e.DB.prepare("SELECT 1").first();
              return { changed: id === T1, newStartPageToken: "1" };
            },
          } as DriveClient;
        },
      });
      expect(meter.used()).toBeLessThanOrEqual(50);
      expect(await lastError(T1)).toBeUndefined();
      expect(await setting(T1, SETTINGS_KEYS.syncLock)).toBeUndefined();
    });

    it("a library too big for one Free invocation, started with a fresh allowance, is recorded (with backoff) instead of retried every minute", async () => {
      await connect(T1, { root: "root-big" });
      const meter = meterD1(LEGACY);
      await expect(
        runCronTick(meter.env, deps({ [T1]: bigLib("big", 30) })),
      ).rejects.toThrow();
      expect(meter.used()).toBeLessThanOrEqual(50);
      expect((await lastError(T1))?.message).toMatch(/too large/i);
      expect(await setting(T1, SETTINGS_KEYS.syncLock)).toBeUndefined();
    });

    it("D1_QUERIES_PER_INVOCATION raises the limit for Workers Paid; junk or less than 50 keeps the Free 50", () => {
      expect(d1QueriesPerInvocation({})).toBe(50);
      expect(
        d1QueriesPerInvocation({ D1_QUERIES_PER_INVOCATION: "1000" }),
      ).toBe(1000);
      for (const junk of ["x", "10", "", "-5", "50.5"])
        expect(
          d1QueriesPerInvocation({ D1_QUERIES_PER_INVOCATION: junk }),
        ).toBe(50);
    });

    it("tells the sync what it need not clear: no recorded error / no warm back-off means two deletes less", async () => {
      await connect(T1, { root: "root-a" });
      await connect(T2, { root: "root-b", lastOk: ago(30 * MIN), idle: true });
      await put(
        T2,
        SETTINGS_KEYS.syncLastError,
        JSON.stringify({ at: ago(20 * MIN), message: "sync failed" }),
      );
      const seen = new Map<string, unknown>();
      for (const m of [0, 1])
        await runCronTick(MULTI, {
          now: new Date(real() + m * MIN),
          driveFor: () => lib("q", ["Q"]),
          warm: async () => ({ skipped: "idle" }),
          sync: async (_e, t, _d, run) => {
            seen.set(t, run.skipClear);
            await put(t, SETTINGS_KEYS.syncLastOk, ago(0));
            return { ...SYNC_OK_RESULT };
          },
        });
      expect(seen.get(T1)).toEqual({ error: true, warmIdle: true });
      expect(seen.get(T2)).toEqual({ error: false, warmIdle: false });
    });

    it("known-due tenants are synced before any check spends queries or Drive calls", async () => {
      const dA = counted(lib("a", ["A"]));
      const dB = counted(lib("b", ["B"]));
      await connect(T1, {
        root: "root-a",
        token: "1",
        lastOk: ago(CRON_SAFETY_SYNC_MS + MIN),
      });
      await connect(T2, {
        root: "root-b",
        token: "1",
        lastOk: ago(3 * MIN),
        idle: true,
      });
      await runCronTick(MULTI, deps({ [T1]: dA, [T2]: dB }));
      expect(dB.n).toBe(0);
      expect(dA.n).toBe(1); // only the sync's own change detection
    });
  });

  describe("tenants beyond the list bound", () => {
    const seedMore = async (n: number) => {
      const stmts = [];
      for (let i = 0; i < n; i++) {
        const t = tenantId(i);
        stmts.push(
          env.DB.prepare(
            "INSERT INTO tenants (id, subdomain, name, timezone, locale) VALUES (?1, ?2, ?2, 'UTC', 'es')",
          ).bind(t, `p${i}`),
          env.DB.prepare(
            "INSERT INTO settings (tenant_id,key,value) VALUES (?1,?2,'enc')",
          ).bind(t, SETTINGS_KEYS.googleRefreshToken),
        );
      }
      for (let i = 0; i < stmts.length; i += 50)
        await env.DB.batch(stmts.slice(i, i + 50));
    };
    // T1..T3 of the file are connected-less here: they are not listed.

    it("exactly CRON_TENANTS_MAX connected tenants: one list query, nothing logged", async () => {
      await seedMore(CRON_TENANTS_MAX);
      const err = vi.spyOn(console, "error").mockImplementation(() => {});
      const { e, seen } = recording(MULTI);
      await runCronTick(e, deps({}, { driveFor: () => lib("q", ["Q"]) }));
      expect(seen.filter((q) => /from tenants/i.test(q)).length).toBe(1);
      expect(err).not.toHaveBeenCalled();
    });

    it("over the bound: the list is paged by the clock, every page is served, one log line per tick with counts only", async () => {
      await seedMore(CRON_TENANTS_MAX + 7);
      const err = vi.spyOn(console, "error").mockImplementation(() => {});
      const servedIds = new Set<string>();
      for (let m = 0; m < 4; m++) {
        err.mockClear();
        await runCronTick(MULTI, {
          now: new Date(START + m * MIN),
          warm: async () => ({ skipped: "idle" }),
          driveFor: (_e, id) => {
            servedIds.add(id);
            return lib("q", ["Q"]);
          },
          // Every tenant is known due (never synced): the first of each window syncs.
          sync: async (_e, id) => {
            servedIds.add(id);
            return { ...SYNC_OK_RESULT };
          },
        });
        const lines = err.mock.calls.filter(
          (c) =>
            String(c[0]).startsWith("cron:") && /exceed/.test(String(c[0])),
        );
        expect(lines).toHaveLength(1);
        expect(String(lines[0][0])).toContain(String(CRON_TENANTS_MAX + 7));
        expect(String(lines[0][0])).not.toContain(tenantId(0));
      }
      // Both pages were visited (ids of the second page are the last 7).
      expect([...servedIds].some((i) => i >= tenantId(CRON_TENANTS_MAX))).toBe(
        true,
      );
      expect([...servedIds].some((i) => i < tenantId(CRON_TENANTS_MAX))).toBe(
        true,
      );
    });
  });

  describe("timeouts", () => {
    const hung = (): DriveClient => ({
      ...lib("x", ["X"]),
      listChanges: () => new Promise(() => {}),
    });

    it("a hung check counts as a failed check: recorded under that tenant only, backed off, the rest go on", async () => {
      let hungCalls = 0;
      const h = hung();
      const watched: DriveClient = {
        ...h,
        listChanges: () => {
          hungCalls++;
          return h.listChanges("x");
        },
      };
      await connect(T1, {
        root: "root-a",
        token: "1",
        lastOk: ago(3 * MIN),
        idle: true,
      });
      await connect(T2, { root: "root-b", token: "0", lastOk: ago(3 * MIN) });
      const dB = lib("b", ["Beta"]);
      const d = (extra: TickDeps = {}) =>
        deps({ [T1]: watched, [T2]: dB }, { checkTimeoutMs: 30, ...extra });
      await runCronTick(MULTI, d());
      expect(hungCalls).toBe(1);
      expect((await lastError(T1))?.message).toMatch(/timed out/i);
      expect(await lastError(T2)).toBeUndefined();
      expect(await galleries(T2)).toBe(1);
      await runCronTick(MULTI, d());
      expect(hungCalls).toBe(1); // normal backoff
    });

    it("the per-check race is not shorter than a healthy refresh + call and not longer than the per-call abort; the phase has a deadline", () => {
      expect(CRON_CHECK_TIMEOUT_MS).toBe(4_000);
      expect(CRON_CHECK_TIMEOUT_MS).toBeLessThanOrEqual(CRON_FETCH_TIMEOUT_MS);
      expect(CRON_CHECK_PHASE_MS).toBe(8_000);
      expect(CRON_CHECK_PHASE_MS).toBeGreaterThanOrEqual(CRON_CHECK_TIMEOUT_MS);
    });

    it("a slow but healthy check (longer than the old 1 s race) completes and is not reported as a timeout", async () => {
      await connect(T2, { root: "root-b", token: "0", lastOk: ago(3 * MIN) });
      const slow: DriveClient = {
        ...lib("b", ["B"]),
        listChanges: async () => {
          await new Promise((r) => setTimeout(r, 1_200));
          return { changed: true, newStartPageToken: "1" };
        },
      };
      await runCronTick(MULTI, deps({ [T2]: slow }));
      expect(await lastError(T2)).toBeUndefined();
      expect(await galleries(T2)).toBe(1);
    });

    it("several hung tenants cannot stretch the check phase past its deadline; the rest wait for the next tick, unrecorded", async () => {
      const ids: string[] = [];
      let calls = 0;
      for (let i = 0; i < 8; i++) {
        const id = tenantId(i);
        await addTenant(id, `h${i}`);
        await connect(id, {
          root: `root-${i}`,
          token: "1",
          lastOk: ago(3 * MIN),
          idle: true,
        });
        ids.push(id);
      }
      const hungDrive: DriveClient = {
        ...lib("x", ["X"]),
        listChanges: () => {
          calls++;
          return new Promise(() => {});
        },
      };
      // The phase deadline reads an injected clock that advances 40 ms per hung
      // check (what its timeout costs), so the count does not depend on how
      // fast this machine runs the D1 writes in between.
      let clock = 0;
      const hungTicking: DriveClient = {
        ...hungDrive,
        listChanges: () => {
          const r = hungDrive.listChanges("1");
          clock += 40;
          return r;
        },
      };
      await runCronTick(MULTI, {
        now: new Date(),
        warm: async () => ({ skipped: "idle" }),
        driveFor: () => hungTicking,
        checkTimeoutMs: 40,
        checkPhaseMs: 100,
        clock: () => clock,
      });
      // Checks start at 0 and 40 (60 ms left: enough), not at 80 (20 ms left).
      expect(calls).toBe(2);
      // Only the checks that timed out are recorded; the ones not started are not.
      const recorded = (
        (await all(
          "SELECT COUNT(*) AS n FROM settings WHERE key = 'sync_last_error'",
        )) as { n: number }[]
      )[0].n;
      expect(recorded).toBe(calls);
    });

    it("the check phase deadline is measured on the injected clock", async () => {
      for (let i = 0; i < 8; i++) {
        const id = tenantId(i);
        await addTenant(id, `c${i}`);
        await connect(id, {
          root: `root-${i}`,
          token: "1",
          lastOk: ago(3 * MIN),
          idle: true,
        });
      }
      let clock = 0;
      let calls = 0;
      const quick: DriveClient = {
        ...lib("x", ["X"]),
        listChanges: async () => {
          calls++;
          clock += 30;
          return { changed: false, newStartPageToken: "1" };
        },
      };
      await runCronTick(MULTI, {
        now: new Date(),
        warm: async () => ({ skipped: "idle" }),
        driveFor: () => quick,
        checkTimeoutMs: 40,
        checkPhaseMs: 100,
        clock: () => clock,
      });
      // Checks start at 0, 30, 60 (40 ms left: enough) and not at 90 (10 left).
      expect(calls).toBe(3);
    });

    it("the last check of the phase is cut to the time the phase has left", async () => {
      await connect(T2, {
        root: "root-b",
        token: "1",
        lastOk: ago(3 * MIN),
        idle: true,
      });
      const hungOne: DriveClient = {
        ...lib("b", ["B"]),
        listChanges: () => new Promise(() => {}),
      };
      const t0 = Date.now();
      await runCronTick(MULTI, {
        now: new Date(),
        warm: async () => ({ skipped: "idle" }),
        driveFor: () => hungOne,
        checkTimeoutMs: 5_000,
        checkPhaseMs: 600,
      });
      expect(Date.now() - t0).toBeLessThan(1_500);
    });

    it("every Drive and OAuth fetch of a tick drive carries an abort signal", async () => {
      const enc = await encryptTenantSecret(
        "R",
        env.TOKEN_KEY,
        T2,
        SETTINGS_KEYS.googleRefreshToken,
      );
      await put(T2, SETTINGS_KEYS.googleRefreshToken, enc);
      const signals: boolean[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          signals.push(init?.signal instanceof AbortSignal);
          const url = String(input instanceof Request ? input.url : input);
          return url.includes("oauth2")
            ? new Response(
                JSON.stringify({ access_token: "A", expires_in: 3600 }),
              )
            : new Response(
                JSON.stringify({ changes: [], newStartPageToken: "9" }),
                {
                  headers: { "Content-Type": "application/json" },
                },
              );
        }),
      );
      const d = getTenantDrive(MULTI, T2, { fetchTimeoutMs: 5_000 });
      await d.listChanges("1");
      expect(signals.length).toBeGreaterThanOrEqual(2);
      expect(signals.every(Boolean)).toBe(true);
      // Without the option (requests) nothing is added.
      signals.length = 0;
      await getTenantDrive(MULTI, T2).listChanges("1");
      expect(signals.every((x) => !x)).toBe(true);
    });
  });

  describe("change-triggered syncs are spaced", () => {
    it("a tenant whose Drive changes every minute is synced by change at most once per CRON_MIN_CHANGE_SYNC_MS", async () => {
      await connect(T2, { root: "root-b", token: "1", lastOk: ago(3 * MIN) });
      let n = 0;
      const always: DriveClient = {
        ...lib("b", ["B"]),
        listChanges: async () => ({ changed: true, newStartPageToken: "9" }),
      };
      const syncAt: number[] = [];
      for (let m = 0; m < 10; m++)
        await runCronTick(MULTI, {
          now: new Date(START + m * MIN),
          driveFor: () => always,
          warm: async () => ({ skipped: "idle" }),
          sync: async () => {
            syncAt.push(m);
            n++;
            return { ...SYNC_OK_RESULT };
          },
        });
      expect(n).toBe(Math.ceil(10 / (CRON_MIN_CHANGE_SYNC_MS / MIN)));
      for (let i = 1; i < syncAt.length; i++)
        expect(syncAt[i] - syncAt[i - 1]).toBeGreaterThanOrEqual(
          CRON_MIN_CHANGE_SYNC_MS / MIN,
        );
    });
  });

  describe("check errors versus the safety clock", () => {
    const quiet = () => lib("b", ["B"]);
    it("a failed CHECK does not postpone the safety sync", async () => {
      await connect(T2, {
        root: "root-b",
        token: "1",
        lastOk: ago(CRON_SAFETY_SYNC_MS + MIN),
      });
      await put(
        T2,
        SETTINGS_KEYS.syncLastError,
        JSON.stringify({
          at: ago(6 * MIN),
          message: "Drive check failed",
          kind: "check",
        }),
      );
      const before = await setting(T2, SETTINGS_KEYS.syncLastOk);
      await runCronTick(MULTI, deps({ [T2]: quiet() }));
      expect(await setting(T2, SETTINGS_KEYS.syncLastOk)).not.toBe(before);
    });

    it("a failed SYNC does count as an attempt (not retried before the safety interval)", async () => {
      await connect(T2, {
        root: "root-b",
        token: "1",
        lastOk: ago(CRON_SAFETY_SYNC_MS + MIN),
        idle: true,
      });
      await put(
        T2,
        SETTINGS_KEYS.syncLastError,
        JSON.stringify({ at: ago(6 * MIN), message: "sync failed" }),
      );
      const before = await setting(T2, SETTINGS_KEYS.syncLastOk);
      await runCronTick(MULTI, deps({ [T2]: quiet() }));
      expect(await setting(T2, SETTINGS_KEYS.syncLastOk)).toBe(before);
    });

    it("a failing check is recorded as a check error", async () => {
      await connect(T1, {
        root: "root-a",
        token: "1",
        lastOk: ago(3 * MIN),
        idle: true,
      });
      const bad: DriveClient = {
        ...quiet(),
        listChanges: async () => {
          throw new DriveError(403, "x");
        },
      };
      await runCronTick(MULTI, deps({ [T1]: bad }));
      const raw = JSON.parse((await setting(T1, SETTINGS_KEYS.syncLastError))!);
      expect(raw.kind).toBe("check");
    });

    it("a later good check clears the stale check error, never a sync error", async () => {
      await connect(T1, {
        root: "root-a",
        token: "1",
        lastOk: ago(3 * MIN),
        idle: true,
      });
      await connect(T2, {
        root: "root-b",
        token: "1",
        lastOk: ago(3 * MIN),
        idle: true,
      });
      const old = ago(6 * MIN);
      await put(
        T1,
        SETTINGS_KEYS.syncLastError,
        JSON.stringify({
          at: old,
          message: "Drive check failed",
          kind: "check",
        }),
      );
      await put(
        T2,
        SETTINGS_KEYS.syncLastError,
        JSON.stringify({ at: old, message: "sync failed" }),
      );
      await runCronTick(MULTI, deps({ [T1]: quiet(), [T2]: quiet() }));
      expect(await setting(T1, SETTINGS_KEYS.syncLastError)).toBeUndefined();
      expect(await lastError(T2)).toMatchObject({ message: "sync failed" });
    });
  });

  describe("changes feed paging", () => {
    function pagedDrive() {
      let calls = 0;
      const fetchImpl = (async (input: RequestInfo | URL) => {
        calls++;
        const url = new URL(
          String(input instanceof Request ? input.url : input),
        );
        const tok = url.searchParams.get("pageToken");
        const next = Number(tok) + 1;
        return new Response(
          JSON.stringify(
            next < 40
              ? { nextPageToken: String(next), changes: [{ fileId: "f" }] }
              : { newStartPageToken: "end", changes: [] },
          ),
          { headers: { "Content-Type": "application/json" } },
        );
      }) as typeof fetch;
      const drive = createDriveClient(async () => "t", { fetch: fetchImpl });
      return { drive, calls: () => calls };
    }
    it("stops after the first page that shows a change when asked to", async () => {
      const p = pagedDrive();
      expect(
        (await p.drive.listChanges("1", { stopAtFirstChange: true })).changed,
      ).toBe(true);
      expect(p.calls()).toBe(1);
    });
    it("without the option it still follows the feed to its end (the sync needs the new token)", async () => {
      const p = pagedDrive();
      const r = await p.drive.listChanges("1");
      expect(r.newStartPageToken).toBe("end");
      expect(p.calls()).toBeGreaterThan(30);
    });
    it("the tick's check asks for the early stop", async () => {
      const seenOpts: unknown[] = [];
      await connect(T2, {
        root: "root-b",
        token: "1",
        lastOk: ago(3 * MIN),
        idle: true,
      });
      await runCronTick(
        MULTI,
        deps({
          [T2]: {
            ...lib("b", ["B"]),
            listChanges: async (_t: string, o?: unknown) => {
              seenOpts.push(o);
              return { changed: false, newStartPageToken: "1" };
            },
          } as DriveClient,
        }),
      );
      expect(seenOpts).toEqual([{ stopAtFirstChange: true }]);
    });
  });
});

describe("T7.6 scheduled entry and wrangler", () => {
  it("every cron expression runs the tick; handlers can be injected", async () => {
    const calls: string[] = [];
    for (const cron of ["* * * * *", "*/15 * * * *", "0 3 * * *"])
      await dispatchScheduled(cron, env, {
        tick: async () => void calls.push(cron),
      });
    expect(calls).toEqual(["* * * * *", "*/15 * * * *", "0 3 * * *"]);
  });

  it("wrangler declares the one every-minute trigger, within the 5 of Workers Free", async () => {
    const txt = await import("../wrangler.jsonc?raw").then((m) => m.default);
    const m = /"crons":\s*\[([^\]]*)\]/.exec(txt);
    const crons = m![1]
      .split(",")
      .map((s) => s.trim().replace(/"/g, ""))
      .filter(Boolean);
    expect(crons).toEqual(["* * * * *"]);
  });
});

void encryptSecret;
