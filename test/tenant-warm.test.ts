import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { getDb, schema } from "../app/db";
import {
  scheduleWarmAtPublish,
  warmGalleryAtPublish,
  warmGalleryOnOpen,
  warmGalleryPending,
} from "../app/lib/server/gallery-warm";
import { saveCursor, START } from "../app/lib/server/gallery-warm-cursor";
import { walkGrid } from "../app/lib/server/gallery-warm-walk";
import {
  emptySweepTotals,
  SWEEP_MIN_AGE_MS,
  sweepPage,
} from "../app/lib/server/orphan-sweep";
import {
  getTenantSetting,
  putTenantSetting,
  SETTINGS_KEYS,
} from "../app/lib/server/settings";
import {
  runWarmCron,
  warmPendingGalleries,
} from "../app/lib/server/warm-after-sync";
import { warmCoverPhoto } from "../app/lib/server/warm-cover";
import { stillAvailable } from "../app/lib/server/warm-gate";
import { markWarmed } from "../app/lib/server/warm-key";
import { staleRows } from "../app/lib/server/warm-stale";
import {
  runScheduledWarm,
  warmBatch,
  warmProgress,
} from "../app/lib/server/warm";
import { clearCache } from "./support/cache";
import { migrateDb, resetTables } from "./support/d1";
import { uuid } from "./support/fake-r2";
import { recordingEnv, type Seen } from "./support/recording-db";
import { ensureTenantB, T1, T2, TABLES } from "./support/tenant-public";
import { recordR2 } from "./support/r2-recorder";
import { fakeWarmDrive, noRatePrune, variantVersions } from "./support/warm";

/**
 * T7.2i: the warm paths and the orphan sweep with TWO tenants that both hold
 * stale photos, published galleries with the SAME slug, settings and pending
 * marks. Every function takes its tenant, selects only that tenant's rows and
 * reads/writes only that tenant's settings; a Drive client never fetches a
 * file of the other tenant.
 */
const db = getDb(env);
const e = { ...env, DRIVE_MODE: "google" } as Env;
const SIDES = { a: T1, b: T2 } as const;
type Side = keyof typeof SIDES;
const gid = (s: Side) =>
  `gggggggg-0000-0000-0000-00000000000${s === "a" ? 1 : 2}`;
const pid = (s: Side, i: number) => `p-${s}-${i}`;
const SLUG = "boda";

async function seedSide(s: Side, photos = 2) {
  await db.insert(schema.galleries).values({
    id: gid(s),
    tenantId: SIDES[s],
    driveFolderId: "folder-" + s,
    slug: SLUG,
    title: "T " + s,
    status: "published",
    createdAt: "2026-01-01T00:00:00.000Z",
  });
  for (let i = 0; i < photos; i++)
    await db.insert(schema.photos).values({
      id: pid(s, i),
      tenantId: SIDES[s],
      galleryId: gid(s),
      baseName: pid(s, i),
      driveHighresId: `HI-${pid(s, i)}`,
      driveWebId: `WEB-${pid(s, i)}`,
      driveThumbId: `TH-${pid(s, i)}`,
      driveWmId: `WM-${pid(s, i)}`,
      driveThumbWmId: `TWM-${pid(s, i)}`,
      variantVersions: variantVersions(),
      width: 300,
      height: 200,
    });
}
const photoRow = async (id: string) =>
  (await db.select().from(schema.photos).where(eq(schema.photos.id, id)))[0];
const keysOf = async () =>
  (await env.CACHE.list()).objects.map((o) => o.key).sort();
const setting = (t: string, key: string) =>
  env.DB.prepare("SELECT value FROM settings WHERE tenant_id = ?1 AND key = ?2")
    .bind(t, key)
    .first<{ value: string }>()
    .then((r) => r?.value);
const allFetchedBelong = (calls: string[], s: Side) =>
  calls.every((c) => c.endsWith(`-${s}-0`) || c.endsWith(`-${s}-1`));
const other = (s: Side): Side => (s === "a" ? "b" : "a");

beforeAll(async () => {
  await migrateDb();
  // The T7.2z end state: one settings key per tenant (the stamp trigger writes one row each).
  await ensureTenantB();
});
beforeEach(async () => {
  noRatePrune();
  await resetTables(...TABLES);
  await clearCache();
  await seedSide("a");
  await seedSide("b");
});
afterEach(() => vi.restoreAllMocks());

describe("T7.2i cron warm per tenant", () => {
  it.each(["a", "b"] as Side[])(
    "warmBatch(%s) warms only that tenant's photos and never fetches the other's files",
    async (s) => {
      const { drive, calls } = fakeWarmDrive();
      const r = await warmBatch(e, SIDES[s], { drive });
      expect(r.warmed).toBe(2);
      expect(calls).toHaveLength(4);
      expect(allFetchedBelong(calls, s)).toBe(true);
      expect((await photoRow(pid(s, 0))).cacheWarmKey).not.toBeNull();
      expect((await photoRow(pid(other(s), 0))).cacheWarmKey).toBeNull();
      expect((await photoRow(pid(other(s), 0))).cacheExpectedKey).toBeNull();
      expect(
        (await keysOf()).every((k) => k.startsWith(`t/${SIDES[s]}/p-${s}-`)),
      ).toBe(true);
    },
  );

  it("staleRows selects and writes the expected key only inside the tenant", async () => {
    const r = await staleRows(e, T2);
    expect(r.rows.map((x) => x.photo.id).sort()).toEqual([
      pid("b", 0),
      pid("b", 1),
    ]);
    expect((await photoRow(pid("a", 0))).cacheExpectedKey).toBeNull();
    expect((await photoRow(pid("b", 0))).cacheExpectedKey).not.toBeNull();
  });

  it("a blank tenant is refused before any query or Drive call", async () => {
    const { drive, calls } = fakeWarmDrive();
    const { e: rec, seen } = recordingEnv(e);
    await expect(warmBatch(rec, "", { drive })).rejects.toThrow();
    await expect(staleRows(rec, "  ")).rejects.toThrow();
    await expect(runScheduledWarm(rec, "", drive)).rejects.toThrow();
    expect(calls).toEqual([]);
    expect(seen).toEqual([]);
  });

  it("runScheduledWarm(B) uses B's locks and idle marker: A's sync lock, warm lock and idle do not affect it", async () => {
    const future = new Date(Date.now() + 600_000).toISOString();
    await putTenantSetting(e, T1, SETTINGS_KEYS.syncLock, `${future}|x`);
    await putTenantSetting(e, T1, SETTINGS_KEYS.warmLock, `${future}|x`);
    await putTenantSetting(e, T1, SETTINGS_KEYS.warmIdle, future);
    const { drive, calls } = fakeWarmDrive();
    const r = await runScheduledWarm(e, T2, drive);
    expect(r.skipped).toBeUndefined();
    expect(r.warmed).toBe(2);
    expect(allFetchedBelong(calls, "b")).toBe(true);
    // A's three rows are untouched; B's lock is gone.
    expect(await setting(T1, SETTINGS_KEYS.warmLock)).toBe(`${future}|x`);
    expect(await setting(T1, SETTINGS_KEYS.warmIdle)).toBe(future);
    expect(await setting(T2, SETTINGS_KEYS.warmLock)).toBeUndefined();
    // And the same call for A is blocked by A's own sync lock.
    expect((await runScheduledWarm(e, T1, drive)).skipped).toBe("sync_running");
  });

  it("A's warm lock blocks A only; B's lock blocks B only", async () => {
    const future = new Date(Date.now() + 600_000).toISOString();
    await putTenantSetting(e, T2, SETTINGS_KEYS.warmLock, `${future}|held`);
    const { drive } = fakeWarmDrive();
    expect((await runScheduledWarm(e, T2, drive)).skipped).toBe("locked");
    expect((await runScheduledWarm(e, T1, drive)).warmed).toBe(2);
    expect(await setting(T2, SETTINGS_KEYS.warmLock)).toBe(`${future}|held`);
    expect(await setting(T1, SETTINGS_KEYS.warmLock)).toBeUndefined();
  });

  it("warm_idle is set from the tenant's own stale list: B idle although A still has stale photos", async () => {
    await env.DB.prepare("DELETE FROM photos WHERE tenant_id = ?1")
      .bind(T2)
      .run();
    const { drive } = fakeWarmDrive();
    const r = await runScheduledWarm(e, T2, drive);
    expect(r.stale).toBe(0);
    expect(await setting(T2, SETTINGS_KEYS.warmIdle)).toBeDefined();
    expect(await setting(T1, SETTINGS_KEYS.warmIdle)).toBeUndefined();
    // B idle: its next run is skipped, A's is not.
    expect((await runScheduledWarm(e, T2, drive)).skipped).toBe("idle");
    expect((await runScheduledWarm(e, T1, drive)).warmed).toBe(2);
    // A had stale photos: its idle marker stays unset.
    expect(await setting(T1, SETTINGS_KEYS.warmIdle)).toBeUndefined();
  });

  it("every settings statement of a run names its tenant and none names the other", async () => {
    const { e: rec, seen } = recordingEnv(e);
    await runScheduledWarm(rec, T2, fakeWarmDrive().drive);
    const touching = seen.filter((s) => /\bsettings\b/.test(s.sql));
    expect(touching.length).toBeGreaterThan(3);
    for (const s of touching) {
      expect(s.binds).toContain(T2);
      expect(s.binds).not.toContain(T1);
    }
    // Every photo/gallery select or update carries the tenant predicate.
    for (const s of seen.filter((x) => /"photos"|"galleries"/.test(x.sql)))
      expect(s.sql, s.sql).toMatch(/tenant_id/);
  });

  it("runWarmCron(T2) continues only B's pending galleries and leaves A's mark", async () => {
    await putTenantSetting(
      e,
      T1,
      SETTINGS_KEYS.warmPendingPrefix + gid("a"),
      "2026-01-01T00:00:00Z",
    );
    await putTenantSetting(
      e,
      T2,
      SETTINGS_KEYS.warmPendingPrefix + gid("b"),
      "2026-01-01T00:00:00Z",
    );
    // B has nothing stale: its scan is idle and the pending walk runs.
    await env.DB.prepare(
      "UPDATE photos SET cache_expected_key = 'k', cache_warm_key = 'k' WHERE tenant_id = ?1",
    )
      .bind(T2)
      .run();
    const { drive, calls } = fakeWarmDrive();
    await runWarmCron(e, T2, drive);
    expect(calls.length).toBeGreaterThan(0);
    expect(allFetchedBelong(calls, "b")).toBe(true);
    expect(
      await setting(T1, SETTINGS_KEYS.warmPendingPrefix + gid("a")),
    ).toBeDefined();
    expect(
      await setting(T2, SETTINGS_KEYS.warmPendingPrefix + gid("b")),
    ).toBeUndefined();
    expect(
      await setting(T1, SETTINGS_KEYS.warmCursorPrefix + gid("a")),
    ).toBeUndefined();
    expect(
      await setting(T2, SETTINGS_KEYS.warmCursorPrefix + gid("b")),
    ).toBeDefined();
  });
});

describe("T7.2i open, publish, pending and cover warms per tenant", () => {
  it("the open warm resolves the slug inside the tenant (same slug on both sides)", async () => {
    for (const s of ["a", "b"] as Side[]) {
      const { drive, calls } = fakeWarmDrive();
      const r = await warmGalleryOnOpen(e, SIDES[s], drive, SLUG);
      expect(r.warmed).toBeGreaterThan(0);
      expect(allFetchedBelong(calls, s)).toBe(true);
    }
    expect(
      await setting(T1, SETTINGS_KEYS.warmCursorPrefix + gid("a")),
    ).toBeDefined();
    expect(
      await setting(T2, SETTINGS_KEYS.warmCursorPrefix + gid("b")),
    ).toBeDefined();
  });

  it("the publish warm refuses a gallery of another tenant before any fetch", async () => {
    const { drive, calls } = fakeWarmDrive();
    const r = await warmGalleryAtPublish(e, T1, drive, gid("b"));
    expect(r.skipped).toBe("unavailable");
    expect(calls).toEqual([]);
    expect(await keysOf()).toEqual([]);
    const ok = await warmGalleryAtPublish(e, T2, drive, gid("b"));
    expect(ok.warmed).toBeGreaterThan(0);
    expect(allFetchedBelong(calls, "b")).toBe(true);
  });

  it("scheduleWarmAtPublish hands the warm over with the caller's tenant", async () => {
    const pending: Promise<unknown>[] = [];
    const { drive, calls } = fakeWarmDrive();
    scheduleWarmAtPublish(
      e,
      T1,
      { ctx: { waitUntil: (p) => void pending.push(p) }, drive },
      gid("b"),
    );
    await Promise.all(pending);
    expect(calls).toEqual([]);
  });

  it("the cover warm ignores a photo of another tenant", async () => {
    const { drive, calls } = fakeWarmDrive();
    await warmCoverPhoto(e, T1, drive, gid("b"), pid("b", 0));
    expect(calls).toEqual([]);
    await warmCoverPhoto(e, T2, drive, gid("b"), pid("b", 0));
    expect(calls.length).toBeGreaterThan(0);
    expect(allFetchedBelong(calls, "b")).toBe(true);
  });

  it("warmPendingGalleries and warmGalleryPending/walkGrid refuse a gallery of another tenant", async () => {
    const [gB] = await db
      .select()
      .from(schema.galleries)
      .where(eq(schema.galleries.id, gid("b")));
    const { drive, calls } = fakeWarmDrive();
    const span = { start: 0, budget: 40 };
    await expect(warmGalleryPending(e, T1, drive, gB, span)).rejects.toThrow();
    await expect(walkGrid(e, T1, drive, gB, span)).rejects.toThrow();
    // Refused before the guards spent any rate-limit budget of either tenant.
    expect(
      (
        await env.DB.prepare("SELECT count(*) AS n FROM rate_limits").first<{
          n: number;
        }>()
      )?.n,
    ).toBe(0);
    expect(calls).toEqual([]);
    expect(
      await setting(T1, SETTINGS_KEYS.warmCursorPrefix + gid("b")),
    ).toBeUndefined();
    expect(
      await setting(T2, SETTINGS_KEYS.warmCursorPrefix + gid("b")),
    ).toBeUndefined();
    // A pending mark of B read as A finds nothing.
    await putTenantSetting(
      e,
      T2,
      SETTINGS_KEYS.warmPendingPrefix + gid("b"),
      "x",
    );
    const r = await warmPendingGalleries(e, T1, drive);
    expect(r.warmed).toBe(0);
    expect(calls).toEqual([]);
  });

  it("the gate and the marker are tenant-scoped", async () => {
    expect(await stillAvailable(e, T2, gid("b"), false)).toBe(true);
    expect(await stillAvailable(e, T1, gid("b"), false)).toBe(false);
    const [row] = await db
      .select()
      .from(schema.photos)
      .where(eq(schema.photos.id, pid("b", 0)));
    await markWarmed(e, T1, row, false);
    expect((await photoRow(pid("b", 0))).cacheWarmKey).toBeNull();
    await markWarmed(e, T2, row, false);
    expect((await photoRow(pid("b", 0))).cacheWarmKey).not.toBeNull();
  });

  it("the cursor is written only for a gallery of the tenant it is saved for", async () => {
    await saveCursor(
      e,
      T1,
      SETTINGS_KEYS.warmCursorPrefix + gid("b"),
      gid("b"),
      START,
      "s",
    );
    expect(
      await setting(T1, SETTINGS_KEYS.warmCursorPrefix + gid("b")),
    ).toBeUndefined();
    await saveCursor(
      e,
      T2,
      SETTINGS_KEYS.warmCursorPrefix + gid("b"),
      gid("b"),
      START,
      "s",
    );
    expect(
      await setting(T2, SETTINGS_KEYS.warmCursorPrefix + gid("b")),
    ).toBeDefined();
  });

  it("warmProgress counts per tenant", async () => {
    await warmBatch(e, T1, { drive: fakeWarmDrive().drive });
    expect(await warmProgress(e, T1)).toEqual({ warmed: 2, total: 2 });
    expect(await warmProgress(e, T2)).toEqual({ warmed: 0, total: 2 });
    expect(
      await getTenantSetting(e, T2, SETTINGS_KEYS.warmCursorPrefix + gid("a")),
    ).toBeUndefined();
  });
});

describe("T7.2i statements keep their plans and bounds", () => {
  const plansOf = async (seen: Seen[]) =>
    Promise.all(
      seen.map(async (s) => ({
        sql: s.sql,
        plan: (
          (
            await env.DB.prepare(`EXPLAIN QUERY PLAN ${s.sql}`)
              .bind(...s.binds)
              .all()
          ).results as { detail: string }[]
        ).map((r) => r.detail),
      })),
    );

  it("no warm statement scans a table and none binds more than 100 parameters", async () => {
    const { e: rec, seen } = recordingEnv(e);
    await runScheduledWarm(rec, T2, fakeWarmDrive().drive);
    await warmGalleryOnOpen(rec, T1, fakeWarmDrive().drive, SLUG);
    await warmGalleryAtPublish(rec, T1, fakeWarmDrive().drive, gid("a"));
    await warmCoverPhoto(rec, T1, fakeWarmDrive().drive, gid("a"), pid("a", 0));
    await putTenantSetting(
      rec,
      T2,
      SETTINGS_KEYS.warmPendingPrefix + gid("b"),
      "x",
    );
    await runWarmCron(rec, T2, fakeWarmDrive().drive);
    expect(seen.length).toBeGreaterThan(20);
    for (const s of seen) expect(s.binds.length).toBeLessThanOrEqual(100);
    // A plain full scan of a table: "SCAN <table>" without "USING INDEX".
    const scans = (await plansOf(seen)).flatMap((p) =>
      p.plan
        .filter((d) =>
          /^SCAN (photos|galleries|settings|rate_limits)\b(?!.*(INDEX))/.test(
            d,
          ),
        )
        .map((d) => `${d} :: ${p.sql.slice(0, 80)}`),
    );
    expect(scans).toEqual([]);
  });
});

const LATER = new Date(Date.now() + 2 * SWEEP_MIN_AGE_MS);
const sweep = (rec: Env, tenant: string, mode: "scan" | "delete") =>
  sweepPage(rec, tenant, {
    mode,
    cursor: null,
    totals: emptySweepTotals(),
    now: LATER,
  });
/** Writes the three variants of a cache entry for `tenant` under ITS prefix, or legacy (unprefixed) when `tenant` is null. */
const putKeys = (tenant: string | null, id: string, entry = "") =>
  Promise.all(
    ["thumb", "view-sm", "view-lg"].map((v) =>
      env.CACHE.put(
        `${tenant ? `t/${tenant}/` : ""}${id}${entry}/${v}`,
        "xxxx",
      ),
    ),
  );

describe("T7.2i / T7.3 orphan sweep per tenant (keys carry the tenant prefix)", () => {
  const UA = uuid(0xa1);
  const UB = uuid(0xb1);
  const UORPHAN = uuid(0xdead);
  const UVA = uuid(0xa2); // A's photo, v2 key without a version row
  const UVB = uuid(0xb2); // B's photo, v2 key without a version row

  const addPhoto = (t: string, id: string) =>
    db.insert(schema.photos).values({
      id,
      tenantId: t,
      galleryId: t === T1 ? gid("a") : gid("b"),
      baseName: id,
      driveHighresId: "HI-" + id,
    });

  /** Each tenant's keys under its own prefix, plus one orphan in each namespace. */
  async function seedKeys() {
    await addPhoto(T1, UA);
    await addPhoto(T2, UB);
    await addPhoto(T1, UVA);
    await addPhoto(T2, UVB);
    for (const [t, ids] of [
      [T1, [UA, UORPHAN, UVA]],
      [T2, [UB, UORPHAN, UVB]],
    ] as const)
      for (const id of ids) await putKeys(t, id);
    await putKeys(T1, UVA, "/v2");
    await putKeys(T2, UVB, "/v2");
  }
  const dropTenantB = async () => {
    await resetTables(...TABLES);
    await env.DB.prepare("DELETE FROM tenants WHERE id = ?1").bind(T2).run();
  };
  afterEach(async () => {
    await resetTables(...TABLES);
    await ensureTenantB();
  });
  const keysOfTenant = async (t: string) =>
    (await keysOf()).filter((k) => k.startsWith(`t/${t}/`));

  it("A's sweep deletes only A's orphans and never lists, names or deletes B's keys", async () => {
    await seedKeys();
    const rec = recordR2(env.CACHE);
    const scan = await sweep({ ...e, CACHE: rec.bucket } as Env, T1, "scan");
    expect(scan.totals.orphans).toBe(6); // A's UORPHAN and A's UVA/v2
    await sweep({ ...e, CACHE: rec.bucket } as Env, T1, "delete");
    expect(rec.named.some((k) => k.includes(T2))).toBe(false);
    const leftB = await keysOfTenant(T2);
    for (const id of [UB, UORPHAN, UVB])
      for (const v of ["thumb", "view-sm", "view-lg"])
        expect(leftB).toContain(`t/${T2}/${id}/${v}`);
    for (const v of ["thumb", "view-sm", "view-lg"])
      expect(leftB).toContain(`t/${T2}/${UVB}/v2/${v}`);
    const leftA = await keysOfTenant(T1);
    // Its own v2 key without a version row and its object without a row are A's orphans.
    expect(leftA.some((k) => k.includes(`/${UVA}/v2/`))).toBe(false);
    expect(leftA.some((k) => k.includes(UORPHAN))).toBe(false);
    expect(leftA).toContain(`t/${T1}/${UA}/thumb`);
  });

  it("B's sweep leaves A's keys alone, and the two tenants swap roles symmetrically", async () => {
    await seedKeys();
    await sweep(e, T2, "delete");
    const leftB = await keysOfTenant(T2);
    expect(leftB.some((k) => k.includes(`/${UVB}/v2/`))).toBe(false);
    expect(leftB.some((k) => k.includes(UORPHAN))).toBe(false);
    const leftA = await keysOfTenant(T1);
    for (const v of ["thumb", "view-sm", "view-lg"]) {
      expect(leftA).toContain(`t/${T1}/${UA}/${v}`);
      expect(leftA).toContain(`t/${T1}/${UVA}/v2/${v}`);
      expect(leftA).toContain(`t/${T1}/${UORPHAN}/${v}`);
    }
  });

  it("a legacy object with no row cannot be attributed: held, never deleted, while 2 tenants exist", async () => {
    await seedKeys();
    await putKeys(null, UORPHAN);
    const r = await sweep(e, T1, "scan"); // first page: the tenant's own prefix
    expect(r.cursor).toBe("1:");
    let cursor: string | null = r.cursor;
    let totals = r.totals;
    while (cursor) {
      const page = await sweepPage(e, T1, {
        mode: "delete",
        cursor,
        totals,
        now: LATER,
      });
      cursor = page.cursor;
      totals = page.totals;
    }
    expect(totals.held).toBeGreaterThanOrEqual(3);
    const left = await keysOf();
    for (const v of ["thumb", "view-sm", "view-lg"])
      expect(left).toContain(`${UORPHAN}/${v}`);
  });

  it("with a single tenant on the platform a legacy object with no row is an orphan (T6.59 behaviour)", async () => {
    await seedKeys();
    await dropTenantB();
    await seedSide("a");
    await putKeys(null, UORPHAN);
    let cursor: string | null = null;
    let totals = emptySweepTotals();
    do {
      const page: Awaited<ReturnType<typeof sweepPage>> = await sweepPage(
        e,
        T1,
        { mode: "delete", cursor, totals, now: LATER },
      );
      cursor = page.cursor;
      totals = page.totals;
    } while (cursor);
    expect(totals.orphans).toBeGreaterThanOrEqual(3);
    expect(
      (await keysOf()).filter(
        (k) => !k.startsWith("t/") && k.startsWith(UORPHAN),
      ),
    ).toEqual([]);
  });

  it("fails closed: a blank tenant, or a tenants lookup that errors, deletes nothing", async () => {
    await seedKeys();
    await putKeys(null, UORPHAN);
    const deletes: unknown[] = [];
    const bucket = new Proxy(env.CACHE, {
      get(t, p) {
        const v = (t as never)[p];
        if (p === "delete")
          return (k: unknown) => (deletes.push(k), Promise.resolve());
        return typeof v === "function"
          ? (v as (...a: unknown[]) => unknown).bind(t)
          : v;
      },
    }) as R2Bucket;
    const base = { ...e, CACHE: bucket } as Env;
    await expect(sweep(base, "", "delete")).rejects.toThrow();
    const failing = {
      ...base,
      DB: new Proxy(env.DB, {
        get(t, p) {
          const v = (t as never)[p];
          if (p !== "prepare")
            return typeof v === "function"
              ? (v as (...a: unknown[]) => unknown).bind(t)
              : v;
          return (sql: string) => {
            if (/FROM "?tenants"?/i.test(sql)) throw new Error("boom");
            return (v as (s: string) => D1PreparedStatement).call(t, sql);
          };
        },
      }),
    } as Env;
    // The tenants lookup only happens for a LEGACY key without a row (phase 1+).
    let cursor: string | null = null;
    let totals = emptySweepTotals();
    await expect(
      (async () => {
        do {
          const page: Awaited<ReturnType<typeof sweepPage>> = await sweepPage(
            failing,
            T1,
            { mode: "delete", cursor, totals, now: LATER },
          );
          cursor = page.cursor;
          totals = page.totals;
        } while (cursor);
      })(),
    ).rejects.toThrow();
    // Nothing deleted by the failing legacy page (the prefix page deleted only A's own orphans).
    expect((await keysOf()).filter((k) => k.startsWith(UORPHAN))).toHaveLength(
      3,
    );
  });

  it("another tenant's pending deletes do not matter, own pending stays held", async () => {
    await seedKeys();
    await putTenantSetting(
      e,
      T1,
      SETTINGS_KEYS.r2PendingDeletes,
      JSON.stringify([`${UVA}/v2`]),
    );
    await sweep(e, T1, "delete");
    expect(
      (await keysOf()).filter((k) => k.startsWith(`t/${T1}/${UVA}/v2/`)),
    ).toHaveLength(3);
  });

  it("statements: the photo and version lookups are the tenant's, no scans", async () => {
    await seedKeys();
    const { e: rec, seen } = recordingEnv(e);
    await sweep(rec, T1, "delete");
    const lookups = seen.filter((s) =>
      /FROM photos|photo_versions/.test(s.sql),
    );
    expect(lookups.length).toBeGreaterThan(0);
    for (const s of lookups) expect(s.binds).toContain(T1);
    const scans = (
      await Promise.all(
        seen.map(async (s) => ({
          s,
          plan: (
            (
              await env.DB.prepare(`EXPLAIN QUERY PLAN ${s.sql}`)
                .bind(...s.binds)
                .all()
            ).results as { detail: string }[]
          ).map((r) => r.detail),
        })),
      )
    ).flatMap((p) =>
      p.plan.filter((d) =>
        /^SCAN (photos|photo_versions|settings)\b(?!.*INDEX)/.test(d),
      ),
    );
    expect(scans).toEqual([]);
  });
});
