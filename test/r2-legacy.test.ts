import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getDb, schema } from "../app/db";
import { TENANT_1_ID as T1 } from "../app/lib/constants";
import {
  COPY_PAGE_KEYS,
  copyLegacyPage,
  DELETE_PAGE_KEYS,
  deleteLegacyPage,
  emptyLegacyTotals,
} from "../app/lib/server/r2-legacy";
import type { LegacyTotals } from "../app/lib/server/r2-legacy";
import { serveLogo } from "../app/lib/server/logo";
import { putTenantSetting, SETTINGS_KEYS } from "../app/lib/server/settings";
import { clearCache } from "./support/cache";
import { migrateDb, resetTables } from "./support/d1";
import { recordR2 } from "./support/r2-recorder";
import { recordingEnv } from "./support/recording-db";
import { ensureTenantB, T2 } from "./support/tenant-public";

/**
 * T7.3 one-time copy of tenant #1's legacy R2 keys to `t/<#1>/...` and the
 * second step that deletes the legacy keys with a verified copy. Both are
 * paginated, idempotent, bounded and tenant #1 only.
 */
const G = "aaaaaaaa-0000-4000-8000-00000000000a";
const pid = (n: number) =>
  `aaaaaaaa-1111-4111-8111-${n.toString(16).padStart(12, "0")}`;
const NEW = `t/${T1}/`;
const db = getDb(env);
const SUBREQUEST_BUDGET = 45; // of the 50 per invocation, five spare

async function legacyPhoto(n: number, body = "jpeg-bytes", variant = "thumb") {
  await env.CACHE.put(`${pid(n)}/${variant}`, body, {
    httpMetadata: { contentType: "image/webp" },
    customMetadata: { fileId: `f${n}`, wm: "0", v: "2026-01-01T00:00:00Z" },
  });
}
async function photoRow(n: number) {
  await db.insert(schema.photos).values({
    id: pid(n),
    tenantId: T1,
    galleryId: G,
    baseName: "b" + n,
    driveHighresId: "h",
  });
}
const keys = async () =>
  (await env.CACHE.list()).objects.map((o) => o.key).sort();

type Fault = { op: "get" | "put" | "head" | "delete"; key: RegExp };
/** A bucket that throws on matching calls, recording every call. */
function bucketWith(faults: Fault[] = []) {
  const rec = recordR2(env.CACHE);
  const bucket = new Proxy(rec.bucket, {
    get(t, p) {
      const v = (t as never)[p];
      if (typeof v !== "function") return v;
      const fn = v as (...a: unknown[]) => unknown;
      return (...a: unknown[]) => {
        const first = a[0];
        const ks = Array.isArray(first) ? first : [first];
        if (
          faults.some(
            (f) =>
              f.op === p &&
              (p === "list" ||
                ks.some((k) => typeof k === "string" && f.key.test(k))),
          )
        )
          throw new Error("boom");
        return fn.apply(t, a);
      };
    },
  });
  return { rec, bucket: bucket as R2Bucket };
}

async function walk(
  step: typeof copyLegacyPage,
  e: Env,
  tenantId = T1,
  maxPages = 100,
) {
  let cursor: string | null = null;
  let totals: LegacyTotals = emptyLegacyTotals();
  let pages = 0;
  do {
    const page = await step(e, tenantId, { cursor, totals });
    cursor = page.cursor;
    totals = page.totals;
    pages++;
  } while (cursor !== null && pages < maxPages);
  return { totals, pages, cursor };
}

beforeAll(async () => {
  await migrateDb();
  await ensureTenantB();
});
beforeEach(async () => {
  await resetTables(
    "settings",
    "photo_versions",
    "photos",
    "galleries",
    "clients",
  );
  await clearCache();
  await db.insert(schema.galleries).values({
    id: G,
    tenantId: T1,
    driveFolderId: "f",
    slug: "g",
    title: "G",
    status: "published",
  });
});

describe("T7.3 copy step", () => {
  it("copies body, content type and metadata to the new key and keeps the old one", async () => {
    await photoRow(1);
    await legacyPhoto(1);
    const { totals } = await walk(copyLegacyPage, env as Env);
    expect(totals).toMatchObject({ copied: 1, skipped: 0, failed: 0 });
    expect(await keys()).toEqual(
      [`${pid(1)}/thumb`, `${NEW}${pid(1)}/thumb`].sort(),
    );
    const copy = (await env.CACHE.get(`${NEW}${pid(1)}/thumb`))!;
    expect(await copy.text()).toBe("jpeg-bytes");
    expect(copy.httpMetadata?.contentType).toBe("image/webp");
    expect(copy.customMetadata).toEqual({
      fileId: "f1",
      wm: "0",
      v: "2026-01-01T00:00:00Z",
    });
  });

  it("is idempotent: a second walk copies nothing and skips what is there", async () => {
    for (const n of [1, 2]) {
      await photoRow(n);
      await legacyPhoto(n);
    }
    await walk(copyLegacyPage, env as Env);
    const again = await walk(copyLegacyPage, env as Env);
    expect(again.totals).toMatchObject({ copied: 0, skipped: 2, failed: 0 });
  });

  it("never overwrites a key the app already wrote under the new prefix", async () => {
    await photoRow(1);
    await legacyPhoto(1);
    await env.CACHE.put(`${NEW}${pid(1)}/thumb`, "fresh");
    const { totals } = await walk(copyLegacyPage, env as Env);
    expect(totals).toMatchObject({ copied: 0, skipped: 1 });
    expect(await (await env.CACHE.get(`${NEW}${pid(1)}/thumb`))!.text()).toBe(
      "fresh",
    );
  });

  it("copies versioned keys only when the version row exists, and skips orphans (no row)", async () => {
    await photoRow(1);
    await legacyPhoto(1, "v1");
    await env.CACHE.put(`${pid(1)}/v2/thumb`, "v2-live");
    await env.CACHE.put(`${pid(1)}/v3/thumb`, "v3-no-row");
    await legacyPhoto(2, "no-photo-row");
    await env.DB.prepare(
      "INSERT INTO photo_versions (tenant_id, photo_id, gallery_id, version, round_id, drive_highres_id) VALUES (?1, ?2, ?3, 2, NULL, 'h')",
    )
      .bind(T1, pid(1), G)
      .run();
    const { totals } = await walk(copyLegacyPage, env as Env);
    expect(totals).toMatchObject({ copied: 2, ignored: 2, failed: 0 });
    expect((await keys()).filter((k) => k.startsWith(NEW))).toEqual([
      `${NEW}${pid(1)}/thumb`,
      `${NEW}${pid(1)}/v2/thumb`,
    ]);
  });

  it("copies the studio and client logos named by the current pointers only", async () => {
    const v = "0123456789abcdef";
    const old = "fedcba9876543210";
    await putTenantSetting(
      env,
      T1,
      SETTINGS_KEYS.logoOnLight,
      JSON.stringify({ t: "image/png", v }),
    );
    await env.DB.prepare(
      "INSERT INTO clients (tenant_id, id, slug, name, logo_type, logo_v) VALUES (?1, ?2, 'acme', 'Acme', 'image/png', ?3)",
    )
      .bind(T1, "cccccccc-1111-4111-8111-000000000001", v)
      .run();
    for (const k of [
      `brand/logo-on-light-${v}`,
      `brand/logo-on-light-${old}`,
      `brand/logo-on-dark-${v}`,
      `brand/client-logo-cccccccc-1111-4111-8111-000000000001-${v}`,
      `brand/client-logo-cccccccc-1111-4111-8111-000000000001-${old}`,
      `brand/client-logo-cccccccc-1111-4111-8111-0000000000ff-${v}`,
    ])
      await env.CACHE.put(k, "logo", { customMetadata: { v } });
    const { totals } = await walk(copyLegacyPage, env as Env);
    expect(totals).toMatchObject({ copied: 2, ignored: 4, failed: 0 });
    expect((await keys()).filter((k) => k.startsWith(NEW))).toEqual([
      `${NEW}brand/client-logo-cccccccc-1111-4111-8111-000000000001-${v}`,
      `${NEW}brand/logo-on-light-${v}`,
    ]);
    expect(
      (await env.CACHE.get(`${NEW}brand/logo-on-light-${v}`))!.customMetadata,
    ).toEqual({ v });
  });

  it("ignores anything outside the allow-list and never touches other prefixes", async () => {
    await photoRow(1);
    await legacyPhoto(1);
    await env.CACHE.put("abc/def", "x");
    await env.CACHE.put("deadbeef", "x");
    await env.CACHE.put(`t/${T2}/${pid(1)}/thumb`, "b");
    await env.CACHE.put(`t/${T2}/brand/x`, "b");
    const h = bucketWith();
    const { totals } = await walk(copyLegacyPage, {
      ...env,
      CACHE: h.bucket,
    } as Env);
    expect(totals).toMatchObject({ copied: 1, ignored: 2 });
    for (const c of h.rec.calls) {
      if (c.op === "list") expect(c.key).toMatch(/^[0-9a-f]$/);
      else expect(c.key.includes(T2)).toBe(false);
    }
    expect((await env.CACHE.get(`t/${T2}/${pid(1)}/thumb`))!.size).toBe(1);
  });

  it("is bounded per page: at most COPY_PAGE_KEYS keys and the subrequest budget, with a resumable cursor", async () => {
    const N = COPY_PAGE_KEYS * 2 + 3;
    for (let n = 1; n <= N; n++) {
      await photoRow(n);
      await legacyPhoto(n);
    }
    let cursor: string | null = null;
    let totals = emptyLegacyTotals();
    let pages = 0;
    do {
      const h = bucketWith();
      const rdb = recordingEnv({ ...env, CACHE: h.bucket } as Env);
      const page: Awaited<ReturnType<typeof copyLegacyPage>> =
        await copyLegacyPage(rdb.e, T1, { cursor, totals });
      expect(h.rec.log.length + rdb.seen.length).toBeLessThanOrEqual(
        SUBREQUEST_BUDGET,
      );
      const lists = h.rec.log.filter((l) => l.startsWith("list"));
      expect(lists).toHaveLength(1);
      expect(JSON.parse(lists[0].slice(5)).limit).toBeLessThanOrEqual(
        COPY_PAGE_KEYS,
      );
      cursor = page.cursor;
      totals = page.totals;
      pages++;
    } while (cursor !== null && pages < 100);
    expect(totals).toMatchObject({ copied: N, failed: 0 });
    expect(pages).toBeGreaterThanOrEqual(3);
    expect((await keys()).filter((k) => k.startsWith(NEW))).toHaveLength(N);
  });

  it("a failed put or get is counted, leaves the old key, and a rerun finishes it", async () => {
    for (const n of [1, 2, 3]) {
      await photoRow(n);
      await legacyPhoto(n);
    }
    const bad = bucketWith([{ op: "put", key: new RegExp(`${pid(2)}`) }]);
    const first = await walk(copyLegacyPage, {
      ...env,
      CACHE: bad.bucket,
    } as Env);
    expect(first.totals).toMatchObject({ copied: 2, failed: 1 });
    expect(await keys()).toContain(`${pid(2)}/thumb`);
    expect(await keys()).not.toContain(`${NEW}${pid(2)}/thumb`);
    const badGet = bucketWith([{ op: "get", key: new RegExp(`^${pid(2)}`) }]);
    const second = await walk(copyLegacyPage, {
      ...env,
      CACHE: badGet.bucket,
    } as Env);
    expect(second.totals).toMatchObject({ copied: 0, skipped: 2, failed: 1 });
    const third = await walk(copyLegacyPage, env as Env);
    expect(third.totals).toMatchObject({ copied: 1, skipped: 2, failed: 0 });
  });

  it("a logo whose new key lacks the pointer's v is reported as attention and its legacy key kept", async () => {
    const v = "0123456789abcdef";
    await putTenantSetting(
      env,
      T1,
      SETTINGS_KEYS.logoOnLight,
      JSON.stringify({ t: "image/png", v }),
    );
    await env.CACHE.put(`brand/logo-on-light-${v}`, "logo", {
      customMetadata: { v },
    });
    await env.CACHE.put(`${NEW}brand/logo-on-light-${v}`, "logo");
    const { totals } = await walk(copyLegacyPage, env as Env);
    expect(totals).toMatchObject({ copied: 0, attention: 1, failed: 0 });
    expect(await env.CACHE.head(`brand/logo-on-light-${v}`)).not.toBeNull();
    expect(
      (await env.CACHE.head(`${NEW}brand/logo-on-light-${v}`))!.customMetadata,
    ).toEqual({});
  });

  it("a failing list is an error, not a silent 'done'", async () => {
    const h = bucketWith([{ op: "list", key: /.*/ }]);
    await expect(
      copyLegacyPage({ ...env, CACHE: h.bucket } as Env, T1, {
        cursor: null,
        totals: emptyLegacyTotals(),
      }),
    ).rejects.toThrow();
  });

  it("never deletes anything", async () => {
    await photoRow(1);
    await legacyPhoto(1);
    const h = bucketWith();
    await walk(copyLegacyPage, { ...env, CACHE: h.bucket } as Env);
    expect(h.rec.calls.filter((c) => c.op === "delete")).toEqual([]);
  });

  it("is for tenant #1 only and refuses before any R2 call", async () => {
    const h = bucketWith();
    for (const t of [T2, "", "..", "a/b"])
      await expect(
        copyLegacyPage({ ...env, CACHE: h.bucket } as Env, t, {
          cursor: null,
          totals: emptyLegacyTotals(),
        }),
      ).rejects.toThrow();
    expect(h.rec.calls).toEqual([]);
  });

  it("refuses a cursor it did not hand out", async () => {
    const h = bucketWith();
    for (const bad of [
      "x",
      "16:",
      "-1:",
      "1.5:",
      "1",
      ":",
      `1:${"a".repeat(2000)}`,
      "1:a\nb",
    ])
      await expect(
        copyLegacyPage({ ...env, CACHE: h.bucket } as Env, T1, {
          cursor: bad,
          totals: emptyLegacyTotals(),
        }),
      ).rejects.toThrow();
    expect(h.rec.calls).toEqual([]);
  });
});

describe("T7.3 delete-legacy step", () => {
  async function copied(n: number, body = "bytes") {
    await photoRow(n);
    await legacyPhoto(n, body);
    // a faithful copy: same bytes, content type and custom metadata
    await env.CACHE.put(`${NEW}${pid(n)}/thumb`, body, {
      httpMetadata: { contentType: "image/webp" },
      customMetadata: { fileId: `f${n}`, wm: "0", v: "2026-01-01T00:00:00Z" },
    });
  }

  it("deletes only legacy keys whose new copy exists with the same size", async () => {
    await copied(1);
    await copied(2, "four");
    await env.CACHE.put(`${NEW}${pid(2)}/thumb`, "different-size"); // mismatch
    await photoRow(3);
    await legacyPhoto(3); // no copy
    const { totals } = await walk(deleteLegacyPage, env as Env);
    expect(totals).toMatchObject({
      deleted: 1,
      kept: 1,
      mismatch: 1,
      unverified: 0,
      failed: 0,
    });
    expect(await keys()).toEqual(
      [
        `${NEW}${pid(1)}/thumb`,
        `${NEW}${pid(2)}/thumb`,
        `${pid(2)}/thumb`,
        `${pid(3)}/thumb`,
      ].sort(),
    );
  });

  it("same size but different metadata or content type is a mismatch and the legacy key stays", async () => {
    await copied(1);
    await copied(2);
    await env.CACHE.put(`${NEW}${pid(1)}/thumb`, "bytes", {
      httpMetadata: { contentType: "image/webp" },
      customMetadata: { fileId: "other", wm: "0", v: "x" },
    });
    await env.CACHE.put(`${NEW}${pid(2)}/thumb`, "bytes", {
      httpMetadata: { contentType: "image/png" },
      customMetadata: { fileId: "f2", wm: "0", v: "2026-01-01T00:00:00Z" },
    });
    const { totals } = await walk(deleteLegacyPage, env as Env);
    expect(totals).toMatchObject({ deleted: 0, mismatch: 2, unverified: 0 });
    expect(await keys()).toHaveLength(4);
  });

  it("a copy whose etag cannot be compared (multipart) is 'unverified' and never trusted on size", async () => {
    await copied(1);
    const stub = new Proxy(env.CACHE, {
      get(t, p) {
        const v = (t as never)[p] as unknown;
        if (typeof v !== "function") return v;
        const fn = v as (...a: unknown[]) => Promise<unknown>;
        if (p !== "head") return fn.bind(t);
        return async (k: string) => {
          const o = (await fn.call(t, k)) as R2Object | null;
          return o && k.startsWith("t/")
            ? Object.create(o, { etag: { value: "abc-2" } })
            : o;
        };
      },
    });
    const { totals } = await walk(deleteLegacyPage, {
      ...env,
      CACHE: stub,
    } as Env);
    expect(totals).toMatchObject({ deleted: 0, unverified: 1, mismatch: 0 });
    expect(await keys()).toHaveLength(2);
  });

  it("a logo copy without the pointer's v keeps the legacy object, so the logo is still served", async () => {
    const v = "0123456789abcdef";
    const body = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
    await putTenantSetting(
      env,
      T1,
      SETTINGS_KEYS.logoOnLight,
      JSON.stringify({ t: "image/png", v }),
    );
    await env.CACHE.put(`brand/logo-on-light-${v}`, body, {
      httpMetadata: { contentType: "image/png" },
      customMetadata: { v },
    });
    await env.CACHE.put(`${NEW}brand/logo-on-light-${v}`, body, {
      httpMetadata: { contentType: "image/png" },
    });
    const { totals } = await walk(deleteLegacyPage, env as Env);
    expect(totals).toMatchObject({ deleted: 0, mismatch: 1 });
    const res = await serveLogo(
      new Request("https://x/brand/logo"),
      "on-light",
      env as Env,
      T1,
    );
    expect(res.status).toBe(200);
  });

  it("a walk after copy then delete leaves exactly the new keys, and is repeatable", async () => {
    for (const n of [1, 2, 3]) {
      await photoRow(n);
      await legacyPhoto(n, "x".repeat(n));
    }
    await walk(copyLegacyPage, env as Env);
    const del = await walk(deleteLegacyPage, env as Env);
    expect(del.totals).toMatchObject({ deleted: 3, kept: 0, failed: 0 });
    expect(await keys()).toEqual(
      [1, 2, 3].map((n) => `${NEW}${pid(n)}/thumb`).sort(),
    );
    const again = await walk(deleteLegacyPage, env as Env);
    expect(again.totals).toMatchObject({ deleted: 0, scanned: 0 });
  });

  it("a failed delete call keeps every key of its page (fail closed) and a rerun finishes", async () => {
    for (const n of [1, 2]) await copied(n);
    const bad = bucketWith([{ op: "delete", key: /.*/ }]);
    const first = await walk(deleteLegacyPage, {
      ...env,
      CACHE: bad.bucket,
    } as Env);
    expect(first.totals).toMatchObject({ deleted: 0, failed: 2 });
    expect(await keys()).toHaveLength(4);
    const second = await walk(deleteLegacyPage, env as Env);
    expect(second.totals).toMatchObject({ deleted: 2, failed: 0 });
  });

  it("a failed verification keeps that key and still deletes the verified ones", async () => {
    for (const n of [1, 2]) await copied(n);
    const bad = bucketWith([
      { op: "head", key: new RegExp(`${NEW}${pid(1)}`) },
    ]);
    const { totals } = await walk(deleteLegacyPage, {
      ...env,
      CACHE: bad.bucket,
    } as Env);
    expect(totals).toMatchObject({ deleted: 1, failed: 1 });
    expect(await keys()).toContain(`${pid(1)}/thumb`);
    expect(await keys()).not.toContain(`${pid(2)}/thumb`);
  });

  it("only legacy keys are ever named by a delete; new keys and other tenants are untouched", async () => {
    await copied(1);
    await env.CACHE.put(`t/${T2}/${pid(1)}/thumb`, "bytes");
    const h = bucketWith();
    await walk(deleteLegacyPage, { ...env, CACHE: h.bucket } as Env);
    const deletes = h.rec.calls.filter((c) => c.op === "delete");
    expect(deletes.map((c) => c.key)).toEqual([`${pid(1)}/thumb`]);
    for (const c of h.rec.calls) expect(c.key.includes(T2)).toBe(false);
    expect(await keys()).toEqual(
      [`${NEW}${pid(1)}/thumb`, `t/${T2}/${pid(1)}/thumb`].sort(),
    );
  });

  it("is bounded per page and resumable", async () => {
    const N = DELETE_PAGE_KEYS + 5;
    for (let n = 1; n <= N; n++) await copied(n);
    let cursor: string | null = null;
    let totals = emptyLegacyTotals();
    let pages = 0;
    do {
      const h = bucketWith();
      const page: Awaited<ReturnType<typeof deleteLegacyPage>> =
        await deleteLegacyPage({ ...env, CACHE: h.bucket } as Env, T1, {
          cursor,
          totals,
        });
      expect(h.rec.log.length).toBeLessThanOrEqual(SUBREQUEST_BUDGET);
      expect(
        h.rec.log.filter((l) => l.startsWith("delete")).length,
      ).toBeLessThanOrEqual(1);
      cursor = page.cursor;
      totals = page.totals;
      pages++;
    } while (cursor !== null && pages < 100);
    expect(totals.deleted).toBe(N);
    expect(await keys()).toHaveLength(N);
  });

  it("is for tenant #1 only and refuses before any R2 call", async () => {
    await copied(1);
    const h = bucketWith();
    for (const t of [T2, "", "..", "a/b"])
      await expect(
        deleteLegacyPage({ ...env, CACHE: h.bucket } as Env, t, {
          cursor: null,
          totals: emptyLegacyTotals(),
        }),
      ).rejects.toThrow();
    expect(h.rec.calls).toEqual([]);
    expect(await keys()).toHaveLength(2);
  });

  it("a forged cursor cannot delete more than a verified copy allows", async () => {
    await photoRow(1);
    await legacyPhoto(1); // no copy
    const { totals } = await (async () => {
      const page = await deleteLegacyPage(env as Env, T1, {
        cursor: "10:",
        totals: emptyLegacyTotals(),
      });
      return page;
    })();
    expect(totals.deleted).toBe(0);
    expect(await keys()).toEqual([`${pid(1)}/thumb`]);
  });
});
