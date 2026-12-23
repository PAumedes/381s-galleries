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
  if (v === T1) return "<tenant1>";
  if (typeof v === "string" && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(v))
    return "<time>";
  return v;
};

beforeAll(migrateDb);
beforeEach(() => resetTables("rate_limits"));
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("T7.2g rate limiter of tenant #1 (golden)", () => {
  it("hit, prune, retry-after, refund and reset statements", async () => {
    // window_start is stored in whole seconds, so on the real clock one second
    // boundary between the first hit and retryAfterFor turns 600 into 599.
    vi.useFakeTimers({ toFake: ["Date"] });
    const { e, seen } = recordingEnv(env);
    const call = (f: () => Promise<unknown>) => f();
    const out: unknown[] = [];
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    out.push(await call(() => hit(e, T1, RULE, "ip:g1")));
    out.push(await call(() => hit(e, T1, RULE, "ip:g1")));
    out.push(await call(() => hit(e, T1, RULE, "ip:g1")));
    vi.spyOn(Math, "random").mockReturnValue(0.001);
    out.push(await call(() => hit(e, T1, RULE, "ip:g2", 1000)));
    out.push(await call(() => retryAfterFor(e, T1, RULE, "ip:g1")));
    await call(() => refundRateLimit(e, T1, RULE, "ip:g1"));
    await call(() => resetRateLimit(e, T1, RULE, "ip:g1"));
    const doc = {
      results: out,
      sql: seen.map((s) => ({ sql: s.sql, binds: s.binds.map(shape) })),
    };
    await expect(JSON.stringify(doc, null, 2)).toMatchFileSnapshot(
      "./golden/rate-limit-tenant1.txt",
    );
  });
});
