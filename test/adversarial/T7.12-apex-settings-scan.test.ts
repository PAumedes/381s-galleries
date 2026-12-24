import { env as testEnv } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import {
  listedStudios,
  serveStudioLogo,
} from "../../app/lib/server/platform-home";
import { migrateDb, resetTables } from "../support/d1";

// T7.12: the apex is anonymous, uncached and unthrottled. Its cost in D1 rows
// read (the Free plan's daily quota, shared by every studio) must depend on the
// number of studios, not on how many settings rows (warm cursors, OAuth
// nonces, ...) all of them have. `settings` has only PRIMARY KEY(tenant_id, key)
// since 0031, so filtering by `key` alone scans the whole table.

const multi = { ...testEnv, TENANT_BASE_DOMAIN: "shots.ar" } as Env;
const ID = "30000000-0000-4000-8000-000000000001";
const NOISE = 3000;

/** env whose D1 records the rows read by every statement it runs. */
function rowsReadMeter() {
  let rows = 0;
  const wrap = (sql: string, binds: unknown[]): unknown => {
    const run = () =>
      testEnv.DB.prepare(sql)
        .bind(...binds)
        .all();
    return {
      bind: (...b: unknown[]) => wrap(sql, b),
      all: async () => {
        const r = await run();
        rows += r.meta.rows_read;
        return r;
      },
      first: async () => {
        const r = await run();
        rows += r.meta.rows_read;
        return r.results[0] ?? null;
      },
    };
  };
  const DB = { prepare: (sql: string) => wrap(sql, []) };
  return { env: { ...multi, DB } as unknown as Env, rows: () => rows };
}

beforeAll(async () => {
  await migrateDb();
  await resetTables("settings");
  await testEnv.DB.prepare(
    "INSERT OR IGNORE INTO tenants (id, subdomain, name, timezone, locale) VALUES (?1, 'ana', 'Ana', 'UTC', 'es')",
  )
    .bind(ID)
    .run();
  await testEnv.DB.prepare(
    "INSERT INTO settings (tenant_id, key, value) VALUES (?1, 'home_listed', '1')",
  )
    .bind(ID)
    .run();
  await testEnv.DB.prepare(
    `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?2)
     INSERT INTO settings (tenant_id, key, value)
     SELECT ?1, 'warm_cursor:' || i, 'done:x' FROM n`,
  )
    .bind(ID, NOISE)
    .run();
});

describe("T7.12 apex D1 rows read", () => {
  it("homepage: does not scan every settings row of every studio", async () => {
    const m = rowsReadMeter();
    expect(await listedStudios(m.env, "shots.ar")).toHaveLength(1);
    expect(m.rows()).toBeLessThan(200);
  });
  it("logo route, studio that does not exist: same bound", async () => {
    const m = rowsReadMeter();
    const res = await serveStudioLogo(
      new Request("https://shots.ar/brand/studio-logo/nobody"),
      m.env,
      "nobody",
    );
    expect(res.status).toBe(404);
    expect(m.rows()).toBeLessThan(200);
  });
  it("logo route, existing studio: same bound", async () => {
    const m = rowsReadMeter();
    await serveStudioLogo(
      new Request("https://shots.ar/brand/studio-logo/ana"),
      { ...m.env, CACHE: testEnv.CACHE } as Env,
      "ana",
    ).catch(() => {});
    expect(m.rows()).toBeLessThan(200);
  });
});
