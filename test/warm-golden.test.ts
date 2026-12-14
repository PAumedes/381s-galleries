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
import { TENANT_1_ID as T1 } from "../app/lib/constants";
import {
  warmGalleryAtPublish,
  warmGalleryOnOpen,
} from "../app/lib/server/gallery-warm";
import {
  emptySweepTotals,
  SWEEP_MIN_AGE_MS,
  sweepPage,
} from "../app/lib/server/orphan-sweep";
import { SETTINGS_KEYS, putTenantSetting } from "../app/lib/server/settings";
import { runWarmCron } from "../app/lib/server/warm-after-sync";
import { warmCoverPhoto } from "../app/lib/server/warm-cover";
import { runScheduledWarm, warmProgress } from "../app/lib/server/warm";
import { clearCache, K } from "./support/cache";
import { migrateDb, resetTables } from "./support/d1";
import { uuid } from "./support/fake-r2";
import { recordingEnv } from "./support/recording-db";
import {
  fakeWarmDrive,
  photoId,
  seedGallery,
  seedPhotos,
  warmGalleryId,
} from "./support/warm";

/**
 * T7.2i characterization (recorded on the code BEFORE the conversion, tenant
 * #1 alone): the statements and results of the cron warm, the open/publish
 * warms, the cover warm, the pending-gallery cron, the progress count and the
 * orphan sweep. The conversion may only add the `tenant_id` predicate / bind
 * (and the lock row naming its tenant).
 */
const shape = (v: unknown): unknown => {
  if (v === T1) return "<tenant1>";
  if (typeof v !== "string") return v;
  return (
    v
      .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "<time>")
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f-]{22}/g, "<uuid>")
      // the warm_stamp trigger writes a random value
      .replace(/"s":"[0-9a-f]+"/g, '"s":"<stamp>"')
  );
};

beforeAll(migrateDb);
beforeEach(async () => {
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  await resetTables("settings", "rate_limits", "photos", "galleries");
  await clearCache();
});
afterEach(() => vi.restoreAllMocks());

describe("T7.2i warm and sweep of tenant #1 (golden)", () => {
  it("cron warm, open/publish/cover warm, pending cron, progress and sweep statements", async () => {
    const g1 = warmGalleryId(1);
    const g2 = warmGalleryId(2);
    const g3 = warmGalleryId(3);
    await seedGallery(g1, { createdAt: "2026-01-01T00:00:00.000Z" });
    await seedPhotos(g1, 3);
    await seedGallery(g2, { createdAt: "2026-01-02T00:00:00.000Z" });
    await seedPhotos(g2, 2);
    await seedGallery(g3, { createdAt: "2026-01-03T00:00:00.000Z" });
    await seedPhotos(g3, 2);
    const base = { ...env, DRIVE_MODE: "google" } as Env;
    const rec = recordingEnv(base);
    const out: unknown[] = [];

    out.push(await runScheduledWarm(rec.e, T1, fakeWarmDrive().drive));
    out.push(
      await warmGalleryOnOpen(
        rec.e,
        T1,
        fakeWarmDrive().drive,
        "s-" + g2.slice(-3),
      ),
    );
    out.push(await warmGalleryAtPublish(rec.e, T1, fakeWarmDrive().drive, g3));
    out.push(
      await warmCoverPhoto(
        rec.e,
        T1,
        fakeWarmDrive().drive,
        g1,
        photoId(g1, 0),
      ),
    );
    await putTenantSetting(
      rec.e,
      T1,
      SETTINGS_KEYS.warmPendingPrefix + g1,
      "2026-01-01T00:00:00Z",
    );
    out.push(await runWarmCron(rec.e, T1, fakeWarmDrive().drive));
    out.push(await warmProgress(rec.e, T1));
    out.push(await warmProgress(rec.e, T1, g1));

    await env.CACHE.put(K(`${uuid(900)}/thumb`), "xxxx");
    await env.CACHE.put(K(`${uuid(901)}/view-sm`), "xxxx");
    const later = new Date(Date.now() + 2 * SWEEP_MIN_AGE_MS);
    const scan = await sweepPage(rec.e, T1, {
      mode: "scan",
      cursor: null,
      totals: emptySweepTotals(),
      now: later,
    });
    const del = await sweepPage(rec.e, T1, {
      mode: "delete",
      cursor: null,
      totals: emptySweepTotals(),
      now: later,
    });
    out.push(scan, del);
    const doc = {
      results: out,
      sql: rec.seen.map((s) => ({ sql: s.sql, binds: s.binds.map(shape) })),
    };
    await expect(JSON.stringify(doc, null, 2)).toMatchFileSnapshot(
      "./golden/warm-tenant1.txt",
    );
  });
});
