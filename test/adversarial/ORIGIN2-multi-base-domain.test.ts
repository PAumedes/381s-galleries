import { describe, expect, it } from "vitest";
import { TENANT_1_ID } from "../../app/lib/constants";
import { canonicalOrigin } from "../../app/lib/server/public-url";
import {
  hostConfigProblems,
  type HostConfig,
} from "../support/wrangler-config";

describe("ORIGIN2: several TENANT_BASE_DOMAINs", () => {
  it("PUBLIC_ORIGIN under the 2nd base domain, row subdomain = its label: the row resolves there, links must use it", () => {
    const o = canonicalOrigin(
      {
        PUBLIC_ORIGIN: "https://pato.other.ar",
        TENANT_BASE_DOMAIN: "shots.ar,other.ar",
      },
      { id: TENANT_1_ID, subdomain: "pato", customHost: null },
    );
    expect(o).toBe("https://pato.other.ar");
  });

  it("hostConfigProblems accepts a PUBLIC_ORIGIN under one of several base domains with its wildcard route", () => {
    const c: HostConfig = {
      routes: [
        { pattern: "*.shots.ar/*", zone_name: "shots.ar" },
        { pattern: "*.other.ar/*", zone_name: "other.ar" },
        { pattern: "app.shots.ar", custom_domain: true },
      ] as never,
      vars: {
        STUDIO_NAME: "S",
        PUBLIC_ORIGIN: "https://pato.shots.ar",
        TENANT_BASE_DOMAIN: "shots.ar,other.ar",
        OAUTH_CALLBACK_ORIGIN: "https://app.shots.ar",
      } as never,
    };
    expect(hostConfigProblems(c, ["app.shots.ar"])).toEqual([]);
  });
});
