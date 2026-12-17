import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { TENANT_1_ID } from "../app/lib/constants";
import {
  deleteTenantStep,
  TENANT_DELETE_ORDER,
  TenantDeleteError,
} from "../app/lib/server/tenant-delete";
import { observePrepares } from "../app/lib/server/tenant-db";
import { migrateDb, resetTables } from "./support/d1";
import { fakeBucket } from "./support/fake-r2";
import {
  addPhotos,
  addTenant,
  countAll,
  listAll,
  putObjects,
  seedTenant,
  TA,
  TB,
  tenantTables,
} from "./support/tenant-seed";

/**
 * T7.8 tenant delete: every row of the tenant in every table, plus its R2
 * prefix, in resumable steps that stay inside the Workers Free limits.
 */
const ALL = [
  "photo_approvals",
  "favorites",
  "downloads",
  "gallery_views",
  "visitors",
  "photo_versions",
  "delivery_rounds",
  "photos",
  "galleries",
  "clients",
  "rate_limits",
  "settings",
  "ignored_folders",
  "tenant_admins",
];

beforeAll(migrateDb);
beforeEach(async () => {
  await resetTables(...ALL);
  await env.DB.prepare("DELETE FROM tenants WHERE id <> ?1")
    .bind(TENANT_1_ID)
    .run();
  for (const k of await listAll("")) await env.CACHE.delete(k);
  await addTenant(TA, "alpha");
  await addTenant(TB, "beta");
  await seedTenant(TA, "a");
  await seedTenant(TB, "b");
});

const tenantRow = (id: string) =>
  env.DB.prepare("SELECT id FROM tenants WHERE id = ?1").bind(id).first();

/** Runs steps until done; returns the per-step call counts (D1 + R2). */
async function runAll(
  e: Pick<Env, "DB" | "CACHE">,
  id: string,
  confirm: string,
  maxCalls?: number,
) {
  let calls = 0;
  const perStep: number[] = [];
  const counted = {
    DB: observePrepares(e as Env, () => calls++).DB,
    CACHE: e.CACHE,
  };
  const bucketCalls = (e as { __calls?: { list: number; delete: number } })
    .__calls;
  for (let i = 0; i < 200; i++) {
    calls = 0;
    const b0 = bucketCalls ? bucketCalls.list + bucketCalls.delete : 0;
    const r = await deleteTenantStep(counted, id, confirm, { maxCalls });
    perStep.push(
      calls + (bucketCalls ? bucketCalls.list + bucketCalls.delete - b0 : 0),
    );
    if (r.done) return perStep;
  }
  throw new Error("did not finish in 200 steps");
}

describe("T7.8 tenant delete: coverage guard", () => {
  it("handles EVERY table that has a tenant_id column (a new table fails here until added)", async () => {
    expect([...TENANT_DELETE_ORDER].sort()).toEqual(await tenantTables());
  });

  it("settings and ignored_folders are NOT exempt, and nothing is exempt", () => {
    expect(TENANT_DELETE_ORDER).toEqual(
      expect.arrayContaining(["settings", "ignored_folders", "rate_limits"]),
    );
  });

  it("deletes children before parents (every FK between listed tables)", async () => {
    const order = [...TENANT_DELETE_ORDER];
    const edges: [string, string][] = [];
    for (const child of order) {
      const fks = (
        await env.DB.prepare(
          `SELECT "table" AS parent FROM pragma_foreign_key_list('${child}')`,
        ).all<{ parent: string }>()
      ).results;
      for (const f of fks)
        if (order.includes(f.parent) && f.parent !== child)
          edges.push([child, f.parent]);
    }
    expect(edges.length).toBeGreaterThan(8);
    for (const [child, parent] of edges)
      expect(
        order.indexOf(child),
        `${child} must go before ${parent}`,
      ).toBeLessThan(order.indexOf(parent));
  });

  it("the seed puts at least one row of tenant A in every table (the fixtures stay exhaustive)", async () => {
    const counts = await countAll(TA);
    for (const t of await tenantTables())
      expect(counts[t], t).toBeGreaterThan(0);
  });
});

describe("T7.8 tenant delete: isolation", () => {
  it("deleting A empties every table of A and leaves B row for row, in D1 and R2", async () => {
    await putObjects(TA, 5);
    await putObjects(TB, 5);
    await env.CACHE.put(`${TENANT_1_ID}/legacy-looking`, "x");
    await env.CACHE.put("legacy-a/thumb", "x"); // unprefixed = tenant #1's legacy
    await env.CACHE.put(`t/${TA}`, "x"); // no trailing slash: not under the prefix
    const beforeB = await countAll(TB);
    const beforeT1 = await countAll(TENANT_1_ID);
    const bKeys = await listAll(`t/${TB}/`);

    await runAll(env, TA, "alpha");

    const after = await countAll(TA);
    for (const t of await tenantTables()) expect(after[t], t).toBe(0);
    expect(await tenantRow(TA)).toBeNull();
    expect(await countAll(TB)).toEqual(beforeB);
    expect(await countAll(TENANT_1_ID)).toEqual(beforeT1);
    expect(await tenantRow(TB)).not.toBeNull();
    expect(await listAll(`t/${TA}/`)).toEqual([]);
    expect(await listAll(`t/${TB}/`)).toEqual(bKeys);
    expect(await env.CACHE.head("legacy-a/thumb")).not.toBeNull();
    expect(
      await env.CACHE.head(`${TENANT_1_ID}/legacy-looking`),
    ).not.toBeNull();
    expect(await env.CACHE.head(`t/${TA}`)).not.toBeNull();
  });

  it("B's rows that look like A's (same keys, same slug, same tokens) survive", async () => {
    await env.DB.prepare(
      "INSERT INTO rate_limits (key, count, window_start, tenant_id) VALUES ('dlj:jti-a', 1, 0, ?1)",
    )
      .bind(TB)
      .run();
    const before = await countAll(TB);
    await runAll(env, TA, "alpha");
    expect(await countAll(TB)).toEqual(before);
  });
});

describe("T7.8 tenant delete: refusals", () => {
  const untouched = async () => {
    const calls: string[] = [];
    const e = observePrepares(env, (q) => calls.push(q));
    const puts: string[] = [];
    const cache = new Proxy(env.CACHE, {
      get(t, p) {
        const v = (t as never)[p];
        if (typeof v !== "function") return v;
        return (...a: unknown[]) => {
          puts.push(String(p));
          return (v as (...x: unknown[]) => unknown).apply(t, a);
        };
      },
    });
    return {
      env: { DB: e.DB, CACHE: cache } as Pick<Env, "DB" | "CACHE">,
      calls,
      puts,
    };
  };

  it("refuses tenant #1 (the owner's own) before any query or R2 call", async () => {
    const x = await untouched();
    await expect(
      deleteTenantStep(x.env, TENANT_1_ID, "studio"),
    ).rejects.toMatchObject({ code: "owner" });
    expect(x.calls).toEqual([]);
    expect(x.puts).toEqual([]);
  });

  it.each([
    ["empty", ""],
    ["wrong", "beta"],
    ["uppercase", "ALPHA"],
    ["padded inside", "al pha"],
    ["with suffix", "alpha.shots.ar"],
    ["prefix only", "alph"],
  ])(
    "refuses when the typed subdomain is %s, and deletes nothing",
    async (_n, typed) => {
      const x = await untouched();
      const before = await countAll(TA);
      await expect(deleteTenantStep(x.env, TA, typed)).rejects.toBeInstanceOf(
        TenantDeleteError,
      );
      await expect(deleteTenantStep(x.env, TA, typed)).rejects.toMatchObject({
        code: "confirm",
      });
      expect(await countAll(TA)).toEqual(before);
      expect(x.puts).toEqual([]);
      for (const q of x.calls) expect(q).toMatch(/^\s*SELECT/i);
    },
  );

  it("accepts the subdomain with surrounding blanks (what a form field can add)", async () => {
    await runAll(env, TA, "  alpha \n");
    expect(await tenantRow(TA)).toBeNull();
  });

  it("an id that is not a tenant id is refused without touching anything", async () => {
    const x = await untouched();
    for (const bad of ["", " ", "../x", "t/", "not-a-uuid", TA.toUpperCase()])
      await expect(
        deleteTenantStep(x.env, bad, "alpha"),
      ).rejects.toBeInstanceOf(TenantDeleteError);
    expect(x.calls).toEqual([]);
  });
});

describe("T7.8 tenant delete: resumable, idempotent, bounded", () => {
  it("an 8-call budget still finishes, step by step, and ends the same", async () => {
    await putObjects(TA, 3);
    const perStep = await runAll(env, TA, "alpha", 8);
    expect(perStep.length).toBeGreaterThan(3);
    for (const n of perStep) expect(n).toBeLessThanOrEqual(8);
    expect(await tenantRow(TA)).toBeNull();
    expect(await listAll(`t/${TA}/`)).toEqual([]);
  });

  it("repeating after it is done is a no-op that reports done", async () => {
    await runAll(env, TA, "alpha");
    const r = await deleteTenantStep(env, TA, "alpha");
    expect(r).toEqual({ done: true, rows: 0, objects: 0 });
    const r2 = await deleteTenantStep(env, TA, "whatever");
    expect(r2.done).toBe(true);
  });

  it("4000 photos (over 100 rows per statement) and 12500 R2 objects (over 1000 per page), every step within 40 calls", async () => {
    await addPhotos(TA, "a", 4000);
    const fake = fakeBucket(0);
    for (let i = 0; i < 12500; i++)
      fake.live.add(`t/${TA}/o/${String(i).padStart(5, "0")}`);
    for (let i = 0; i < 20; i++) fake.live.add(`t/${TB}/o/${i}`);
    fake.live.add("legacy/thumb");
    const e = { DB: env.DB, CACHE: fake.bucket } as Pick<
      Env,
      "DB" | "CACHE"
    > & {
      __calls: typeof fake.calls;
    };
    e.__calls = fake.calls;
    const perStep = await runAll(e, TA, "alpha");
    expect(perStep.length).toBeGreaterThan(1);
    for (const n of perStep) expect(n).toBeLessThanOrEqual(40);
    expect([...fake.live].filter((k) => k.includes(TA))).toEqual([]);
    expect(fake.live.size).toBe(21);
    const after = await countAll(TA);
    for (const t of await tenantTables()) expect(after[t], t).toBe(0);
    expect(await tenantRow(TA)).toBeNull();
    expect((await countAll(TB)).photos).toBe(1);
  });

  it("never passes 1000 keys to one R2 delete", async () => {
    const fake = fakeBucket(0);
    for (let i = 0; i < 2300; i++) fake.live.add(`t/${TA}/o${i}`);
    const sizes: number[] = [];
    const del = fake.bucket.delete.bind(fake.bucket);
    fake.bucket.delete = async (k: string | string[]) => {
      sizes.push(Array.isArray(k) ? k.length : 1);
      return del(k);
    };
    await runAll({ DB: env.DB, CACHE: fake.bucket }, TA, "alpha");
    expect(Math.max(...sizes)).toBeLessThanOrEqual(1000);
    expect(sizes.reduce((a, b) => a + b, 0)).toBe(2300);
  });

  it("an R2 failure mid-way rejects without a detail, keeps the tenant, and the next step resumes", async () => {
    await putObjects(TA, 4);
    let fail = true;
    const cache = new Proxy(env.CACHE, {
      get(t, p) {
        const v = (t as never)[p];
        if (p === "delete" && fail)
          return async () => {
            fail = false;
            throw new Error("r2 down: secret-bucket-detail");
          };
        return typeof v === "function"
          ? (v as (...a: unknown[]) => unknown).bind(t)
          : v;
      },
    });
    const e = { DB: env.DB, CACHE: cache } as Pick<Env, "DB" | "CACHE">;
    await expect(runAll(e, TA, "alpha")).rejects.toThrow();
    expect(await tenantRow(TA)).not.toBeNull();
    await runAll(e, TA, "alpha");
    expect(await tenantRow(TA)).toBeNull();
    expect(await listAll(`t/${TA}/`)).toEqual([]);
  });

  it("a row written while it runs (a sync, a visitor) keeps the tenant alive until the next step removes it", async () => {
    let injected = false;
    const cache = new Proxy(env.CACHE, {
      get(t, p) {
        const v = (t as never)[p];
        if (p === "list")
          return async (...a: unknown[]) => {
            if (!injected) {
              injected = true;
              await env.DB.prepare(
                "INSERT INTO gallery_views (gallery_id, ip_hash, tenant_id) VALUES ('late', 'h', ?1)",
              )
                .bind(TA)
                .run();
            }
            return (v as (...x: unknown[]) => unknown).apply(t, a);
          };
        return typeof v === "function"
          ? (v as (...a: unknown[]) => unknown).bind(t)
          : v;
      },
    });
    const e = { DB: env.DB, CACHE: cache } as Pick<Env, "DB" | "CACHE">;
    const first = await deleteTenantStep(e, TA, "alpha");
    // the late row sits in a table the step already emptied: the tenant row stays
    expect(first.done).toBe(false);
    expect(await tenantRow(TA)).not.toBeNull();
    const second = await deleteTenantStep(e, TA, "alpha");
    expect(second.done).toBe(true);
    expect(await tenantRow(TA)).toBeNull();
  });

  it("a step for a tenant that is already gone still sweeps an orphan prefix", async () => {
    await runAll(env, TA, "alpha");
    await env.CACHE.put(`t/${TA}/late/thumb`, "x");
    const r = await deleteTenantStep(env, TA, "alpha");
    expect(r).toEqual({ done: true, rows: 0, objects: 1 });
    expect(await listAll(`t/${TA}/`)).toEqual([]);
  });

  it("counts what it deleted, numbers only", async () => {
    await putObjects(TA, 7);
    const r = await deleteTenantStep(env, TA, "alpha");
    expect(r.done).toBe(true);
    expect(r.objects).toBe(7);
    expect(r.rows).toBeGreaterThanOrEqual(14);
    expect(Object.keys(r).sort()).toEqual(["done", "objects", "rows"]);
  });

  it("a D1 error that is not a leftover-row conflict is rethrown (no endless 'continue')", async () => {
    const DB = new Proxy(env.DB, {
      get(t, p) {
        const v = (t as never)[p];
        if (p === "prepare")
          return (q: string) => {
            if (/^DELETE FROM tenants/i.test(q.trim()))
              throw new Error("D1_ERROR: disk on fire");
            return t.prepare(q);
          };
        return typeof v === "function"
          ? (v as (...a: unknown[]) => unknown).bind(t)
          : v;
      },
    });
    await expect(
      runAll(
        { DB, CACHE: env.CACHE } as Pick<Env, "DB" | "CACHE">,
        TA,
        "alpha",
      ),
    ).rejects.toThrow(/disk on fire/);
  });
});
