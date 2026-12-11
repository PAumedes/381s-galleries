import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { handleSetApproval } from "../app/lib/server/approvals";
import {
  handleListFavorites,
  handleSetFavorite,
} from "../app/lib/server/favorites";
import { galleryLoader } from "../app/lib/server/gallery-route";
import { serveImage } from "../app/lib/server/images";
import { loader as homeLoader } from "../app/routes/home";
import { migrateDb, resetTables } from "./support/d1";
import { sessionFor } from "./support/public-payloads";
import {
  S,
  T2,
  TABLES,
  browser,
  ctxOf,
  ensureTenantB,
  seedBoth,
} from "./support/tenant-public";

/**
 * T7.2e query plans: the `tenant_id` predicate added to every public statement
 * must not push a hot query to a full scan (so no hot-query index was added in
 * a new migration), and the slug lookups now ride the tenant-leading unique
 * indexes instead of the temporary key-only ones.
 */
const B = S("b");

beforeAll(async () => {
  await migrateDb();
  await env.DB.prepare("DROP INDEX IF EXISTS settings_key_idx").run();
  await env.DB.prepare("DROP INDEX IF EXISTS rate_limits_key_idx").run();
  await ensureTenantB();
});
beforeEach(async () => {
  await resetTables(...TABLES);
  await seedBoth();
});

type Seen = { sql: string; binds: unknown[] };
function recordingEnv(base: Env) {
  const seen: Seen[] = [];
  const DB = new Proxy(base.DB, {
    get(t, p) {
      const v = (t as never)[p];
      if (p !== "prepare")
        return typeof v === "function"
          ? (v as (...a: unknown[]) => unknown).bind(t)
          : v;
      return (sql: string) => {
        const st = (v as (s: string) => D1PreparedStatement).call(t, sql);
        return new Proxy(st, {
          get(tt, pp) {
            const f = (tt as never)[pp];
            if (pp !== "bind")
              return (f as (...a: unknown[]) => unknown).bind(tt);
            return (...a: unknown[]) => {
              seen.push({ sql, binds: a });
              return (f as (...x: unknown[]) => unknown).apply(tt, a);
            };
          },
        });
      };
    },
  });
  return { e: { ...base, DB } as Env, seen };
}

const plansOf = async (seen: Seen[]) =>
  Promise.all(
    seen.map(async (s) => ({
      sql: s.sql,
      plan: (
        (
          await env.DB.prepare(`EXPLAIN QUERY PLAN ${s.sql}`)
            .bind(...s.binds)
            .all()
        ).results as { detail: string }[]
      ).map((r) => r.detail),
    })),
  );

describe("T7.2e public statements keep their plans with tenant predicates", () => {
  it("no statement of the public paths scans a table, and the slug lookups use the tenant indexes", async () => {
    const { e, seen } = recordingEnv(env as Env);
    const json = (body: unknown, cookie: string) =>
      browser("/x", {
        method: "POST",
        headers: { Cookie: cookie, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    await galleryLoader(
      { request: browser("/acme/versionada"), context: ctxOf(T2) } as never,
      { client: "acme", album: "versionada" },
      e,
    );
    await galleryLoader(
      { request: browser("/acme"), context: ctxOf(T2) } as never,
      { album: "acme" },
      e,
    );
    await homeLoader({ request: browser("/"), context: ctxOf(T2) } as never);
    const cv = await sessionFor(B.vers, B.visitorV, T2);
    await handleListFavorites(
      browser("/x", { headers: { Cookie: cv } }),
      "versionada",
      e,
      T2,
    );
    await handleSetApproval(
      json({ photoId: B.versP, version: 2, on: true }, cv),
      "versionada",
      e,
      T2,
    );
    await handleSetFavorite(
      json(
        { photoId: B.bodaP2, on: true },
        await sessionFor(B.boda, B.visitor, T2),
      ),
      "boda",
      e,
      T2,
    );
    await serveImage(
      new Request("https://x.test/img"),
      { photoId: B.bodaP1, variant: "thumb" },
      { ...e, DRIVE_MODE: "mock" } as Env,
      { waitUntil() {} } as never,
      { drive: {} as never, tenantId: T2 },
    );
    const plans = await plansOf(seen);
    expect(plans.length).toBeGreaterThan(15);
    for (const { sql, plan } of plans)
      for (const step of plan)
        expect(
          step.startsWith("SCAN") ? step : "ok",
          `${sql.slice(0, 80)}: ${plan.join(" | ")}`,
        ).toMatch(/^(ok|SCAN CONSTANT ROW)$/);
    const text = plans.map((p) => p.plan.join(" | ")).join("\n");
    expect(text).toContain(
      "SEARCH galleries USING INDEX galleries_slug_nocase_unique (tenant_id=? AND slug=?)",
    );
    expect(text).toContain(
      "SEARCH clients USING INDEX clients_slug_nocase_unique (tenant_id=? AND slug=?)",
    );
    expect(text).toContain(
      "SEARCH visitors USING INDEX visitors_tenant_gallery_id_id_unique (tenant_id=? AND gallery_id=? AND id=?)",
    );
  });
});
