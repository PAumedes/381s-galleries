import { env } from "cloudflare:workers";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { TENANT_1_ID } from "../../app/lib/constants";
import { tenantsAction } from "../../app/lib/server/admin-tenants";
import { clearTenantCache } from "../../app/lib/server/tenant-resolve";
import { accessEnv, installAccess } from "../support/access-jwt";
import { migrateDb, resetTables } from "../support/d1";
import { addTenant, TA, TB } from "../support/tenant-seed";

let access: Awaited<ReturnType<typeof installAccess>>;
const base = {
  ...env,
  ...accessEnv,
  DRIVE_MODE: "google",
  TENANT_BASE_DOMAIN: "shots.ar",
} as Env;
beforeAll(migrateDb);
beforeEach(async () => {
  clearTenantCache();
  access = await installAccess();
  await resetTables("tenant_admins", "settings");
  await env.DB.prepare("DELETE FROM tenants WHERE id <> ?1")
    .bind(TENANT_1_ID)
    .run();
  await addTenant(TA, "alpha");
  await addTenant(TB, "beta");
});
afterEach(() => vi.unstubAllGlobals());

async function act(body: Record<string, string>, e: Env = base) {
  const req = await access.as(
    "https://studio.shots.ar/admin/tenants",
    "admin@example.com",
    {
      method: "POST",
      body: new URLSearchParams(body),
    },
  );
  return tenantsAction(req, e, TENANT_1_ID);
}
const host = (id: string) =>
  env.DB.prepare("SELECT custom_host h FROM tenants WHERE id=?1")
    .bind(id)
    .first<{ h: string | null }>();

describe("T7.8 adversary: custom host", () => {
  it("refuses the host of tenant #1's PUBLIC_ORIGIN when no row holds it (the canonical origin of tenant #1 must stay tenant #1's)", async () => {
    // a fork/deploy where tenant #1's row has no custom_host but PUBLIC_ORIGIN names one
    await env.DB.prepare("UPDATE tenants SET custom_host = NULL WHERE id = ?1")
      .bind(TENANT_1_ID)
      .run();
    const e = {
      ...base,
      PUBLIC_ORIGIN: "https://galleries.example.org",
    } as Env;
    const r = await act(
      {
        intent: "save",
        id: TB,
        name: "B",
        subdomain: "beta",
        customHost: "galleries.example.org",
        maxGalleries: "",
      },
      e,
    );
    expect((await host(TB))?.h).not.toBe("galleries.example.org");
    expect(r.ok).toBe(false);
  });

  it("a save that omits customHost/maxGalleries (hand-posted) does not silently wipe them", async () => {
    await env.DB.prepare(
      "UPDATE tenants SET custom_host='b.example.com', max_galleries=7 WHERE id=?1",
    )
      .bind(TB)
      .run();
    await act({ intent: "save", id: TB, name: "B2", subdomain: "beta" });
    const row = await env.DB.prepare(
      "SELECT custom_host h, max_galleries m FROM tenants WHERE id=?1",
    )
      .bind(TB)
      .first<{ h: string | null; m: number | null }>();
    expect([row?.h, row?.m]).toEqual(["b.example.com", 7]);
  });

  it("a custom host cannot be the host another tenant answers on via a different case/trailing-dot spelling", async () => {
    await env.DB.prepare(
      "UPDATE tenants SET custom_host='a.example.com' WHERE id=?1",
    )
      .bind(TA)
      .run();
    for (const spelling of [
      "A.EXAMPLE.COM",
      " a.example.com ",
      "a.example.com.",
    ]) {
      await act({
        intent: "save",
        id: TB,
        name: "B",
        subdomain: "beta",
        customHost: spelling,
        maxGalleries: "",
      });
      expect((await host(TB))?.h, spelling).not.toBe("a.example.com");
    }
  });
});

describe("T7.8 adversary: admin e-mails", () => {
  it("refuses an address with inner whitespace or a comma list", async () => {
    for (const bad of [
      "a b@c.com",
      "a@b.com,c@d.com",
      "a@b.com;x@y.com",
      "a@b..com",
    ]) {
      const r = await act({ intent: "adminAdd", id: TB, email: bad });
      expect(r.ok, bad).toBe(false);
    }
  });
});
