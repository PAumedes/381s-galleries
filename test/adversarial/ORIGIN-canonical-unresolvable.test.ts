import { describe, expect, it } from "vitest";
import { TENANT_1_ID } from "../../app/lib/constants";
import { canonicalOrigin } from "../../app/lib/server/public-url";

const env = {
  PUBLIC_ORIGIN: "https://pato.shots.ar",
  TENANT_BASE_DOMAIN: "shots.ar",
};

describe("ORIGIN: canonical origin must resolve to the tenant", () => {
  it("merged before the rename (subdomain still `studio`): links must not point to a host that 404s", () => {
    const o = canonicalOrigin(env, {
      id: TENANT_1_ID,
      subdomain: "studio",
      customHost: "gallery.381studios.ar",
    });
    expect(o).not.toBe("https://pato.shots.ar");
  });
  it("tenant #1 renamed later to `foo`: its links must follow", () => {
    const o = canonicalOrigin(env, {
      id: TENANT_1_ID,
      subdomain: "foo",
      customHost: null,
    });
    expect(o).toBe("https://foo.shots.ar");
  });
});
