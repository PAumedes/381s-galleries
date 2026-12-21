import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { TENANT_1_ID } from "../app/lib/constants";
import { meterD1 } from "../app/lib/server/d1-meter";
import { rootData } from "../app/lib/server/root-data";
import { adminLayoutData } from "../app/routes/admin";
import { migrateDb } from "./support/d1";

const e = { ...env, DRIVE_MODE: "mock", ALLOW_DEV_ADMIN: "1" } as Env;
const A = {
  id: TENANT_1_ID,
  subdomain: "studio",
  name: "381 Studios",
  timezone: "America/Argentina/Buenos_Aires",
  customHost: null,
};
beforeAll(migrateDb);

describe("lang-toggle: D1 cost of one revalidation", () => {
  it("counts root + admin layout loader queries", async () => {
    const req = () =>
      new Request("http://localhost/admin", {
        headers: { cookie: "admin_lang=en" },
      });
    const r = meterD1(e);
    await rootData(req(), r.env, A as never, "n");
    const root = r.used();
    const l = meterD1(e);
    await adminLayoutData(req(), l.env, TENANT_1_ID);
    // Neither depends on the language except the root dictionary choice;
    // page loaders come on top of these 5 queries.
    expect({ root, layout: l.used() }).toEqual({ root: 2, layout: 3 });
  });
});
