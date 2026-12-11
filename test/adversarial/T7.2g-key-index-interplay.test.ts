import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PIN_MAX_ATTEMPTS } from "../../app/lib/pin-rules";
import { unlockGallery } from "../../app/lib/server/gallery";
import { hit, type RateRule } from "../../app/lib/server/rate-limit";
import { migrateDb, resetTables } from "../support/d1";
import {
  T1,
  T2,
  TABLES,
  ensureTenantB,
  seedBoth,
} from "../support/tenant-public";

const e = env as Env;
const RULE: RateRule = { scope: "pin", max: 5, windowMs: 600_000 };

beforeAll(async () => {
  await migrateDb();
  await env.DB.prepare("DROP INDEX IF EXISTS settings_key_idx").run();
  await ensureTenantB();
  // NOTE: rate_limits_key_idx is deliberately KEPT: this is production today.
});
beforeEach(async () => {
  await resetTables(...TABLES);
  await seedBoth();
});

describe("T7.2g adversary: temporary UNIQUE rate_limits_key_idx still present", () => {
  it("the index really exists in the migrated schema", async () => {
    const r = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE name = 'rate_limits_key_idx'",
    ).first();
    expect(r).not.toBeNull();
  });

  it("tenant #1 alone keeps counting (PK and key index both conflict)", async () => {
    expect(await hit(e, T1, RULE, "k")).toBe(true);
    expect(await hit(e, T1, RULE, "k")).toBe(true);
    const row = await env.DB.prepare(
      "SELECT count FROM rate_limits WHERE key='pin:k'",
    ).first<{ count: number }>();
    expect(row?.count).toBe(2);
  });

  // Enable in T7.2z: it fails while the temporary UNIQUE rate_limits_key_idx
  // (and settings_key_idx) exist, by design (PLAN T7.2z prerequisite: no
  // second tenant row before T7.2z is deployed). T7.2z drops both and flips this to `it`.
  it.skip("a second tenant hitting the shared unknown-album bucket from the same IP gets a 404, not a thrown D1 error", async () => {
    const form = () =>
      new Request("https://x.example/nope", {
        method: "POST",
        headers: { "CF-Connecting-IP": "203.0.113.5" },
        body: new URLSearchParams({ pin: "0000" }),
      });
    expect((await unlockGallery(form(), "nope", e, T1)).status).toBe(404);
    // B must not 500 because A's row owns the key via the temporary index.
    expect((await unlockGallery(form(), "nope", e, T2)).status).toBe(404);
    expect(PIN_MAX_ATTEMPTS).toBeGreaterThan(1);
  });
});
