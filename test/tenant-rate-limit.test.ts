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
import { PIN_MAX_ATTEMPTS } from "../app/lib/pin-rules";
import { unlockGallery } from "../app/lib/server/gallery";
import {
  hit,
  refundRateLimit,
  resetRateLimit,
  retryAfterFor,
  type RateRule,
} from "../app/lib/server/rate-limit";
import { meterD1 } from "../app/lib/server/d1-meter";
import { migrateDb, resetTables } from "./support/d1";
import { recordingEnv } from "./support/recording-db";
import {
  ensureTenantB,
  seedBoth,
  T1,
  T2,
  TABLES,
} from "./support/tenant-public";

/**
 * T7.2g isolation: the rate limiter with TWO tenants that hold the SAME keys.
 * One tenant's flood (also the shared `unknown` / `noip` buckets) must never
 * spend, lock, reset or prune the other tenant's counters.
 */
const e = env as Env;
const RULE: RateRule = { scope: "pin", max: 2, windowMs: 600_000 };
const rows = async (tenant: string) =>
  (
    await env.DB.prepare(
      "SELECT key, count FROM rate_limits WHERE tenant_id = ?1 ORDER BY key",
    )
      .bind(tenant)
      .all<{ key: string; count: number }>()
  ).results;
const old = () => new Date(Date.now() - 3_600_000).toISOString();

beforeAll(async () => {
  await migrateDb();
  // The T7.2z end state: one rate_limits key per tenant.
  await env.DB.prepare("DROP INDEX IF EXISTS rate_limits_key_idx").run();
  await env.DB.prepare("DROP INDEX IF EXISTS settings_key_idx").run();
  await ensureTenantB();
});
beforeEach(async () => {
  await resetTables(...TABLES);
  await seedBoth();
});
afterEach(() => vi.restoreAllMocks());

describe("T7.2g rate limiter per tenant", () => {
  it("the same key has one counter per tenant", async () => {
    expect(await hit(e, T1, RULE, "k")).toBe(true);
    expect(await hit(e, T1, RULE, "k")).toBe(true);
    expect(await hit(e, T1, RULE, "k")).toBe(false);
    // B's budget is untouched by A's flood.
    expect(await hit(e, T2, RULE, "k")).toBe(true);
    expect(await rows(T1)).toEqual([{ key: "pin:k", count: 3 }]);
    expect(await rows(T2)).toEqual([{ key: "pin:k", count: 1 }]);
  });

  it("retry-after reads the tenant's own window", async () => {
    await env.DB.prepare(
      "INSERT INTO rate_limits (tenant_id, key, count, window_start) VALUES (?1, 'pin:k', 9, ?2)",
    )
      .bind(T1, new Date(Date.now() - 500_000).toISOString())
      .run();
    await hit(e, T2, RULE, "k");
    const a = await retryAfterFor(e, T1, RULE, "k");
    const b = await retryAfterFor(e, T2, RULE, "k");
    expect(a).toBeLessThanOrEqual(100);
    expect(b).toBeGreaterThan(590);
  });

  it("reset and refund touch only the tenant's row", async () => {
    for (const t of [T1, T2]) await hit(e, t, RULE, "k");
    await refundRateLimit(e, T1, RULE, "k");
    expect(await rows(T1)).toEqual([{ key: "pin:k", count: 0 }]);
    expect(await rows(T2)).toEqual([{ key: "pin:k", count: 1 }]);
    await hit(e, T1, RULE, "k");
    await resetRateLimit(e, T2, RULE, "k");
    expect(await rows(T1)).toEqual([{ key: "pin:k", count: 1 }]);
    expect(await rows(T2)).toEqual([]);
  });

  it("the prune of one tenant leaves the other tenant's expired rows alone", async () => {
    for (const t of [T1, T2])
      await env.DB.prepare(
        "INSERT INTO rate_limits (tenant_id, key, count, window_start) VALUES (?1, 'pin:stale', 5, ?2)",
      )
        .bind(t, old())
        .run();
    vi.spyOn(Math, "random").mockReturnValue(0.001);
    await hit(e, T1, RULE, "fresh");
    expect((await rows(T1)).map((r) => r.key)).toEqual(["pin:fresh"]);
    expect((await rows(T2)).map((r) => r.key)).toEqual(["pin:stale"]);
  });

  it("a blank tenant fails closed and writes nothing", async () => {
    for (const bad of ["", "  "]) {
      await expect(hit(e, bad, RULE, "k")).rejects.toThrow();
      await expect(retryAfterFor(e, bad, RULE, "k")).rejects.toThrow();
      await expect(resetRateLimit(e, bad, RULE, "k")).rejects.toThrow();
      await expect(refundRateLimit(e, bad, RULE, "k")).rejects.toThrow();
    }
    expect(await rows("")).toEqual([]);
    const n = await env.DB.prepare("SELECT count(*) n FROM rate_limits").first<{
      n: number;
    }>();
    expect(n?.n).toBe(0);
  });

  it("every statement names the tenant, binds stay far under 100, no extra query", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0.001);
    const { e: rec, seen } = recordingEnv(e);
    await hit(rec, T2, RULE, "k");
    await retryAfterFor(rec, T2, RULE, "k");
    await refundRateLimit(rec, T2, RULE, "k");
    await resetRateLimit(rec, T2, RULE, "k");
    expect(seen).toHaveLength(5); // prune + hit + select + update + delete
    for (const s of seen) {
      expect(s.sql).toMatch(/tenant_id/);
      expect(s.binds).toContain(T2);
      expect(s.binds.length).toBeLessThan(10);
    }
  });

  it("the shared unknown-album bucket is per tenant: A's flood does not lock B", async () => {
    const form = () =>
      new Request("https://gallery.381studios.ar/nope", {
        method: "POST",
        headers: { "CF-Connecting-IP": "203.0.113.77" },
        body: new URLSearchParams({ pin: "0000" }),
      });
    let last = 0;
    for (let i = 0; i <= PIN_MAX_ATTEMPTS + 1; i++)
      last = (await unlockGallery(form(), "nope", e, T1)).status;
    expect(last).toBe(429);
    expect((await unlockGallery(form(), "nope", e, T2)).status).toBe(404);
    expect((await unlockGallery(form(), "nope", e, T1)).status).toBe(429);
    const keys = (r: { key: string }[]) => r.map((x) => x.key.split(":")[0]);
    expect(keys(await rows(T2))).toEqual(["pin"]);
  });

  it("d1-meter counts prepared statements of the env, whatever the tenant (platform level)", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0.5); // no random prune (restored in afterEach)
    const m = meterD1(e);
    await hit(m.env, T1, RULE, "k");
    await hit(m.env, T2, RULE, "k");
    expect(m.used()).toBe(2);
  });
});
