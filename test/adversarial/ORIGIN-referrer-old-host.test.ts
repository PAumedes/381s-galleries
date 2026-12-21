import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { migrateDb } from "../support/d1";
import { visitorInfo } from "../../app/lib/server/visitor-info";

// The own hosts of tenant #1 are data (its tenants row): the schema must exist.
beforeAll(migrateDb);

describe("ORIGIN: a referrer from the tenant's own old custom host is not external", () => {
  it("request on pato.shots.ar, Referer gallery.381studios.ar (tenant #1's custom_host)", async () => {
    const info = await visitorInfo(
      new Request("https://pato.shots.ar/boda", {
        headers: { Referer: "https://gallery.381studios.ar/boda" },
      }),
      {
        ...env,
        PUBLIC_ORIGIN: "https://pato.shots.ar",
        TENANT_BASE_DOMAIN: "shots.ar", // multi-tenant mode: the row is data
      } as never,
      "g1",
    );
    expect(info.referrerHost).toBeNull();
  });
});
