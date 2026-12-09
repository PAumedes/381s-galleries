import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { testMigrations } from "../support/d1";

// 0029 must be a faithful rebuild. The production gallery_views.ip_hash column
// (migration 0003: `ADD ip_hash text`) has NO CHECK; schema.ts declares none either.
// 0029 invents `CHECK(ip_hash IS NULL OR length(ip_hash) <= 64)` on it. A prod row
// longer than 64 chars aborts the whole migration (and with it the auto-deploy).
describe("T7.2a: 0029 adds a constraint production never had (gallery_views.ip_hash)", () => {
  it("a pre-existing gallery_views row with a long ip_hash survives the rebuild", async () => {
    const all = testMigrations();
    const idx = all.findIndex((m) => m.name.startsWith("0029_"));
    await applyD1Migrations(env.DB, all.slice(0, idx));
    await env.DB.prepare(
      "INSERT INTO gallery_views (gallery_id, ip_hash) VALUES ('g1', ?1)",
    )
      .bind("x".repeat(65))
      .run(); // legal on the production schema
    await applyD1Migrations(env.DB, all); // must not throw
    const r = await env.DB.prepare(
      "SELECT length(ip_hash) AS n FROM gallery_views",
    ).all<{ n: number }>();
    expect(r.results).toEqual([{ n: 65 }]);
  });
});
