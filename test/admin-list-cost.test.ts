import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { TENANT_1_ID } from "../app/lib/constants";
import { meterD1 } from "../app/lib/server/d1-meter";
import { adminIndexData } from "../app/routes/admin._index";
import { migrateDb } from "./support/d1";

const base = { ...env, DRIVE_MODE: "mock", ALLOW_DEV_ADMIN: "1" } as Env;

/** Counts the D1 statements running at the same time (their peak). */
function peakInFlight(e: Env) {
  let now = 0;
  let peak = 0;
  const watch = (st: D1PreparedStatement): D1PreparedStatement =>
    new Proxy(st, {
      get(t, p) {
        const f = (t as never)[p] as unknown;
        if (typeof f !== "function") return f;
        if (p === "bind") return (...a: unknown[]) => watch(t.bind(...a));
        return async (...a: unknown[]) => {
          peak = Math.max(peak, ++now);
          try {
            return await (f as (...x: unknown[]) => unknown).apply(t, a);
          } finally {
            now--;
          }
        };
      },
    });
  const DB = new Proxy(e.DB, {
    get(t, p) {
      const f = (t as never)[p] as unknown;
      if (p === "prepare") return (sql: string) => watch(t.prepare(sql));
      return typeof f === "function" ? f.bind(t) : f;
    },
  });
  return { env: { ...e, DB } as Env, peak: () => peak };
}

beforeAll(async () => {
  await migrateDb();
  await env.DB.prepare(
    `INSERT INTO galleries (tenant_id, id, drive_folder_id, slug, title, status)
     WITH RECURSIVE s(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM s WHERE n < 12)
     SELECT ?1, 'g' || n, 'd' || n, 's' || n, 'T ' || n, 'published' FROM s`,
  )
    .bind(TENANT_1_ID)
    .run();
});

const load = (e: Env, path = "/admin") =>
  adminIndexData(new Request(`http://localhost${path}`), e, TENANT_1_ID);

describe("admin gallery list loader: D1 cost", () => {
  it("makes 5 queries whatever the number of galleries or the filter", async () => {
    for (const path of ["/admin", "/admin?cliente=none&q=t"]) {
      const m = meterD1(base);
      const data = await load(m.env, path);
      expect(data.galleries).toHaveLength(12);
      expect(m.used()).toBe(5);
    }
  });

  it("runs its independent queries together, not one after another", async () => {
    const watched = peakInFlight(base);
    const data = await load(watched.env);
    expect(data.total).toBe(12);
    expect(data.galleryUsage).toEqual({ count: 12, max: null });
    expect(watched.peak()).toBe(5);
  });
});
