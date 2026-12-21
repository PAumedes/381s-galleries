import { env as testEnv } from "cloudflare:test";
import {
  beforeAll,
  beforeEach,
  afterEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import worker from "../../workers/app";
import wranglerRaw from "../../wrangler.jsonc?raw";
import { TENANT_1_ID } from "../../app/lib/constants";
import { tenantReturnOrigin } from "../../app/lib/server/oauth-origin";
import { clearTenantCache } from "../../app/lib/server/tenant-resolve";
import { migrateDb } from "../support/d1";
import { parseWrangler } from "../support/wrangler-config";

// A request that reaches the app answers 200 "app".
vi.mock("react-router", async (orig) => ({
  ...(await orig<typeof import("react-router")>()),
  createRequestHandler: () => async () => new Response("app"),
}));

const raw = parseWrangler(wranglerRaw) as unknown as {
  vars: Record<string, string>;
};
/** PRODUCTION vars exactly as wrangler.jsonc declares them (not the legacy test override). */
const prod = { ...testEnv, ...raw.vars } as Env;
const legacy = testEnv as Env;
const ctx = {
  waitUntil: () => undefined,
  passThroughOnException: () => undefined,
} as unknown as ExecutionContext;
const callWith = (e: Env, url: string, init?: RequestInit) =>
  worker.fetch!(new Request(url, init) as never, e, ctx);

beforeAll(migrateDb);
beforeEach(() => clearTenantCache());

describe("T7.13 gallery.381studios.ar behaves like legacy mode", () => {
  it("a fully-qualified Host with a trailing dot is served like in legacy mode (legacyRedirect already normalises it)", async () => {
    const url = "https://gallery.381studios.ar./";
    const before = await callWith(legacy, url);
    expect(before.status).toBe(200); // legacy single-tenant: served
    const after = await callWith(prod, url);
    // Multi-tenant mode answers the generic 404: "identical behaviour" broken.
    expect(after.status).toBe(200);
  });

  it("a D1 failure during the host lookup answers 503, it does not throw (legacy mode made no query here)", async () => {
    const broken = {
      ...prod,
      DB: {
        prepare() {
          throw new Error("D1 unavailable");
        },
        batch() {
          throw new Error("D1 unavailable");
        },
      },
    } as unknown as Env;
    let status: number | "threw";
    try {
      status = (await callWith(broken, "https://gallery.381studios.ar/"))
        .status;
    } catch {
      status = "threw";
    }
    expect(status).toBe(503);
  });
});

describe("T7.13 runbook step 4 after the step 3b rename", () => {
  const SQL = "UPDATE tenants SET subdomain = ?2 WHERE id = ?1";
  beforeEach(async () => {
    await testEnv.DB.prepare(SQL).bind(TENANT_1_ID, "pato").run();
  });
  afterEach(async () => {
    await testEnv.DB.prepare(SQL).bind(TENANT_1_ID, "studio").run();
  });

  it("Connect Google returns tenant #1 to PUBLIC_ORIGIN (gallery.381studios.ar) until the later PUBLIC_ORIGIN change (DEPLOY.md step 4.3)", async () => {
    const req = new Request("https://app.shots.ar/admin/google/callback");
    // Decision: tenantReturnOrigin(tenant #1) is its configured PUBLIC_ORIGIN,
    // not its subdomain; the runbook says so.
    expect(await tenantReturnOrigin(prod, TENANT_1_ID, req)).toBe(
      "https://gallery.381studios.ar",
    );
  });
});
