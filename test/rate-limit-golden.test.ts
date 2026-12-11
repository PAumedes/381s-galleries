import { env } from "cloudflare:workers";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { TENANT_1_ID } from "../app/lib/constants";
import {
  hit,
  refundRateLimit,
  resetRateLimit,
  retryAfterFor,
  type RateRule,
} from "../app/lib/server/rate-limit";
import { migrateDb, resetTables } from "./support/d1";
import { recordingEnv } from "./support/recording-db";

/**
 * T7.2g characterization (recorded on the code BEFORE the tenant conversion,
 * tenant #1 alone): every statement the limiter issues, with its binds. The
 * conversion may only add the `tenant_id` predicate / binding.
 */
const RULE: RateRule = { scope: "pin", max: 2, windowMs: 600_000 };
const shape = (v: unknown): unknown => {
  if (v === TENANT_1_ID) return "<tenant1>";
  if (typeof v === "string" && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(v))
    return "<time>";
  return v;
};

beforeAll(migrateDb);
beforeEach(() => resetTables("rate_limits"));
afterEach(() => vi.restoreAllMocks());

describe("T7.2g rate limiter of tenant #1 (golden)", () => {
  it("hit, prune, retry-after, refund and reset statements", async () => {
    const { e, seen } = recordingEnv(env);
    const call = (f: () => Promise<unknown>) => f();
    const out: unknown[] = [];
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    out.push(await call(() => hit(e, RULE, "ip:g1")));
    out.push(await call(() => hit(e, RULE, "ip:g1")));
    out.push(await call(() => hit(e, RULE, "ip:g1")));
    vi.spyOn(Math, "random").mockReturnValue(0.001);
    out.push(await call(() => hit(e, RULE, "ip:g2", 1000)));
    out.push(await call(() => retryAfterFor(e, RULE, "ip:g1")));
    await call(() => refundRateLimit(e, RULE.scope, "ip:g1"));
    await call(() => resetRateLimit(e, RULE.scope, "ip:g1"));
    const doc = {
      results: out,
      sql: seen.map((s) => ({ sql: s.sql, binds: s.binds.map(shape) })),
    };
    await expect(JSON.stringify(doc, null, 2)).toMatchFileSnapshot(
      "./golden/rate-limit-tenant1.txt",
    );
  });
});
