import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { migrateDb } from "../support/d1";
import { visitorInfo } from "../../app/lib/server/visitor-info";

beforeAll(migrateDb);

describe("ORIGIN2: legacy single-tenant mode stays query-free", () => {
  it("an external Referer costs no D1 query when TENANT_BASE_DOMAIN is unset (nothing to look up: no host can come of the row)", async () => {
    let queries = 0;
    const db = new Proxy(env.DB, {
      get(t, p) {
        if (p === "prepare")
          return (sql: string) => {
            queries++;
            return t.prepare(sql);
          };
        const v = Reflect.get(t, p) as unknown;
        return typeof v === "function" ? v.bind(t) : v;
      },
    });
    const e = { ...env, DB: db } as Record<string, unknown>;
    delete e.TENANT_BASE_DOMAIN;
    delete e.PUBLIC_ORIGIN;
    queries = 0;
    await visitorInfo(
      new Request("https://gal.example/boda", {
        headers: { Referer: "https://google.com/" },
      }),
      e as never,
      "g1",
    );
    expect(queries).toBe(0);
  });
});
