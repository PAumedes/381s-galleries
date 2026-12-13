import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  atLatestVersion,
  loadVersionsOf,
} from "../../app/lib/server/photo-versions";
import { expectedWarmKey } from "../../app/lib/server/warm-key";
import { staleRows } from "../../app/lib/server/warm-stale";
import { clearCache } from "../support/cache";
import { migrateDb, resetTables } from "../support/d1";
import {
  S,
  T2,
  TABLES,
  ensureTenantB,
  seedBoth,
} from "../support/tenant-public";

const B = S("b");

beforeAll(async () => {
  await migrateDb();
  await env.DB.prepare("DROP INDEX IF EXISTS settings_key_idx").run();
  await env.DB.prepare("DROP INDEX IF EXISTS rate_limits_key_idx").run();
  await ensureTenantB();
});
beforeEach(async () => {
  await resetTables(...TABLES);
  await clearCache();
  await seedBoth();
  await env.DB.prepare(
    "UPDATE photos SET cache_expected_key = NULL, cache_warm_key = NULL",
  ).run();
});

describe("T7.2e adversary: the stale scan of a versioned album of tenant B", () => {
  it("computes B's expected warm key from B's version rows (the scan reads them as tenant #1: none)", async () => {
    const r = await staleRows(env as Env, T2);
    const row = r.rows.find((x) => x.photo.id === B.versP);
    expect(row).toBeDefined();
    const [stored] = (
      await env.DB.prepare("SELECT * FROM photos WHERE id = ?1")
        .bind(B.versP)
        .all()
    ).results as unknown[];
    expect(stored).toBeDefined();
    const live = (await loadVersionsOf(env as Env, T2, [B.versP])).get(B.versP);
    expect(live?.length).toBeGreaterThan(1);
    const photo = {
      id: B.versP,
      driveHighresId: "HI-p-vers-b-v1",
      driveTiffId: null,
      driveWebId: "WEB-p-vers-b-v1",
      driveIgId: null,
      driveThumbId: "TH-p-vers-b-v1",
      driveWmId: "WM-p-vers-b-v1",
      driveThumbWmId: "TWM-p-vers-b-v1",
      variantVersions: row!.photo.variantVersions,
    };
    const latest = atLatestVersion(photo as never, live, false);
    // sanity: B's latest version differs from the stored base files
    expect(latest.driveThumbId).not.toBe(photo.driveThumbId);
    expect(row!.photo.driveThumbId).toBe(latest.driveThumbId);
    expect(row!.key).toBe(await expectedWarmKey(latest, false));
  });
});
