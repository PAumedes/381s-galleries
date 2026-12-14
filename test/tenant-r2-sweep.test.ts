import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getDb, schema } from "../app/db";
import { TENANT_1_ID as T1 } from "../app/lib/constants";
import {
  emptySweepTotals,
  SWEEP_MIN_AGE_MS,
  sweepPage,
} from "../app/lib/server/orphan-sweep";
import type { SweepTotals } from "../app/lib/server/orphan-sweep";
import { clearCache } from "./support/cache";
import { migrateDb, resetTables } from "./support/d1";
import { recordR2 } from "./support/r2-recorder";
import { ensureTenantB, T2 } from "./support/tenant-public";

/**
 * T7.3 orphan sweep: per tenant prefix, never across tenants. Tenant #1's
 * sweep additionally walks the legacy (unprefixed) keys; those with no photo
 * row are deletable only while #1 is the only tenant of the platform.
 */
const GA = "aaaaaaaa-0000-4000-8000-00000000000a";
const GB = "bbbbbbbb-0000-4000-8000-00000000000b";
const PA = "aaaaaaaa-1111-4111-8111-00000000000a"; // live photo of #1
const PB = "bbbbbbbb-1111-4111-8111-00000000000b"; // live photo of B
const GONE_A = "aaaaaaaa-2222-4222-8222-00000000000a";
const GONE_B = "bbbbbbbb-2222-4222-8222-00000000000b";
const GONE_X = "cccccccc-2222-4222-8222-00000000000c";
const db = getDb(env);
const under = (t: string) => `t/${t}/`;
const later = () => new Date(Date.now() + 2 * SWEEP_MIN_AGE_MS);
const bytes = new Uint8Array([1, 2, 3]);

async function put(...keys: string[]) {
  for (const k of keys) await env.CACHE.put(k, bytes);
}
const live = async () =>
  (await env.CACHE.list()).objects.map((o) => o.key).sort();

async function walk(
  e: Env,
  tenantId: string,
  mode: "scan" | "delete",
  listLimit = 1000,
) {
  let cursor: string | null = null;
  let totals: SweepTotals = emptySweepTotals();
  let pages = 0;
  do {
    const page = await sweepPage(e, tenantId, {
      mode,
      cursor,
      totals,
      now: later(),
      listLimit,
    });
    cursor = page.cursor;
    totals = page.totals;
    pages++;
  } while (cursor !== null && pages < 100);
  return { totals, pages };
}

beforeAll(async () => {
  await migrateDb();
  await ensureTenantB();
});
beforeEach(async () => {
  await resetTables("settings", "photo_versions", "photos", "galleries");
  await clearCache();
  for (const [t, g, p, slug] of [
    [T1, GA, PA, "a"],
    [T2, GB, PB, "b"],
  ] as const) {
    await db.insert(schema.galleries).values({
      id: g,
      tenantId: t,
      driveFolderId: "f" + g,
      slug,
      title: "G",
      status: "published",
    });
    await db.insert(schema.photos).values({
      id: p,
      tenantId: t,
      galleryId: g,
      baseName: "b",
      driveHighresId: "h",
    });
  }
});

function harness() {
  const rec = recordR2(env.CACHE);
  return { rec, e: { ...env, CACHE: rec.bucket } as Env };
}

describe("T7.3 sweep of tenant B", () => {
  beforeEach(() =>
    put(
      `${under(T2)}${PB}/thumb`,
      `${under(T2)}${GONE_B}/thumb`,
      `${under(T2)}${GONE_B}/v2/view-sm`,
      `${under(T2)}brand/logo-on-light-0123456789abcdef`,
      `${under(T1)}${GONE_A}/thumb`,
      `${GONE_X}/thumb`, // legacy and orphan, but not B's business
    ),
  );

  it("lists ONLY its own prefix and deletes only its own orphans", async () => {
    const h = harness();
    const scan = await walk(h.e, T2, "scan");
    expect(scan.totals).toMatchObject({ scanned: 4, orphans: 2, deleted: 0 });
    expect(scan.totals.ignored).toBe(1); // the logo
    const del = await walk(h.e, T2, "delete");
    expect(del.totals.deleted).toBe(2);
    expect(await live()).toEqual(
      [
        `${under(T2)}${PB}/thumb`,
        `${under(T2)}brand/logo-on-light-0123456789abcdef`,
        `${under(T1)}${GONE_A}/thumb`,
        `${GONE_X}/thumb`,
      ].sort(),
    );
    const lists = h.rec.calls.filter((c) => c.op === "list");
    expect(lists.length).toBeGreaterThan(0);
    for (const l of lists) expect(l.key).toBe(under(T2));
    for (const c of h.rec.calls) expect(c.key.startsWith(under(T2))).toBe(true);
  });

  it("a key of B's namespace for an id that is another tenant's photo is B's orphan (the prefix decides)", async () => {
    await put(`${under(T2)}${PA}/thumb`);
    const del = await walk(harness().e, T2, "delete");
    expect(del.totals.deleted).toBe(3);
    expect(await live()).not.toContain(`${under(T2)}${PA}/thumb`);
    expect(await live()).toContain(`${under(T1)}${GONE_A}/thumb`);
  });

  it("a key that only looks like B's prefix is ignored", async () => {
    await put(
      `t/${T2}x/${GONE_B}/thumb`,
      `t/${T2}/../${GONE_B}/thumb`,
      `t/${GONE_B}/thumb`,
    );
    await walk(harness().e, T2, "delete");
    expect(await live()).toEqual(
      expect.arrayContaining([`t/${T2}x/${GONE_B}/thumb`, `t/${GONE_B}/thumb`]),
    );
  });

  it("paginates by the page limit and ends with a null cursor", async () => {
    const r = await walk(harness().e, T2, "scan", 2);
    expect(r.pages).toBe(2);
    expect(r.totals.scanned).toBe(4);
  });

  it("a malformed tenant fails before any R2 call", async () => {
    const h = harness();
    for (const bad of ["", "..", "a/b"])
      await expect(
        sweepPage(h.e, bad, {
          mode: "delete",
          cursor: null,
          totals: emptySweepTotals(),
        }),
      ).rejects.toThrow();
    expect(h.rec.calls).toEqual([]);
  });

  it("a cursor of the right shape but out of range is refused before anything is deleted", async () => {
    const h = harness();
    for (const bad of ["99:abc", "1:abc", `0:${"a".repeat(2000)}`, "0:a\nb"])
      await expect(
        sweepPage(h.e, T2, {
          mode: "delete",
          cursor: bad,
          totals: emptySweepTotals(),
          now: later(),
        }),
      ).rejects.toThrow();
    expect(h.rec.calls.filter((c) => c.op === "delete")).toEqual([]);
  });

  it("a stale cursor from before T7.3 (a raw R2 cursor, no `<phase>:`) restarts the scan with fresh totals", async () => {
    const h = harness();
    const page = await sweepPage(h.e, T2, {
      mode: "scan",
      cursor: "some/old/raw-r2-cursor",
      totals: { ...emptySweepTotals(), scanned: 500, orphans: 7 },
      now: later(),
    });
    expect(page.totals.scanned).toBe(4); // counted from zero, from the start of B's prefix
    expect(page.totals.orphans).toBe(2);
    const lists = h.rec.log.filter((l) => l.startsWith("list"));
    expect(lists).toEqual([`list {"prefix":"${under(T2)}","limit":1000}`]);
  });
});

describe("T7.3 sweep of tenant #1 and its legacy keys", () => {
  const legacyKeys = () =>
    put(
      `${PA}/thumb`, // live (row)
      `${PA}/v2/thumb`, // v2 of a live photo, no version row: orphan
      `${GONE_A}/thumb`, // no row anywhere
      `${under(T1)}${GONE_A}/view-sm`, // orphan under the prefix
      `${under(T1)}${PA}/thumb`, // live
      `${under(T2)}${GONE_B}/thumb`, // B's: untouched
    );

  it("with two tenants, legacy keys without a row are held, every other orphan goes", async () => {
    await legacyKeys();
    const h = harness();
    const del = await walk(h.e, T1, "delete");
    expect(del.totals).toMatchObject({ orphans: 2, deleted: 2, held: 1 });
    expect(await live()).toEqual(
      [
        `${PA}/thumb`,
        `${GONE_A}/thumb`,
        `${under(T1)}${PA}/thumb`,
        `${under(T2)}${GONE_B}/thumb`,
      ].sort(),
    );
    for (const c of h.rec.calls)
      expect(c.key.startsWith(under(T1)) || !c.key.startsWith("t/")).toBe(true);
    expect(h.rec.calls.some((c) => c.key.includes(T2))).toBe(false);
  });

  it("as the only tenant, a legacy key without any row is an orphan too", async () => {
    for (const table of ["settings", "photos", "galleries"])
      await env.DB.prepare(`DELETE FROM ${table} WHERE tenant_id = ?1`)
        .bind(T2)
        .run();
    await env.DB.prepare("DELETE FROM tenants WHERE id = ?1").bind(T2).run();
    try {
      await put(`${GONE_A}/thumb`, `${PA}/thumb`);
      const del = await walk(harness().e, T1, "delete");
      expect(del.totals.deleted).toBe(1);
      expect(await live()).toEqual([`${PA}/thumb`]);
    } finally {
      await ensureTenantB();
    }
  });

  it("the walk covers the prefix and the sixteen legacy digits and ends", async () => {
    const h = harness();
    const r = await walk(h.e, T1, "scan");
    expect(r.pages).toBe(17);
    const lists = h.rec.calls.filter((c) => c.op === "list").map((c) => c.key);
    expect(lists[0]).toBe(under(T1));
    expect(lists.slice(1)).toEqual([..."0123456789abcdef"]);
  });

  it("another tenant's namespace is never listed, named or deleted", async () => {
    await legacyKeys();
    const h = harness();
    await walk(h.e, T1, "delete");
    expect(h.rec.calls.some((c) => c.key.startsWith(under(T2)))).toBe(false);
  });

  it("legacy keys of a live photo and brand keys survive a delete walk", async () => {
    await put(
      `${PA}/thumb`,
      `${PA}/view-lg`,
      "brand/logo-on-light-0123456789abcdef",
      `brand/client-logo-${PA}-0123456789abcdef`,
    );
    const del = await walk(harness().e, T1, "delete");
    expect(del.totals.deleted).toBe(0);
    expect(await live()).toHaveLength(4);
  });
});
