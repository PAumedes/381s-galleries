import { env as testEnv } from "cloudflare:test";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import worker from "../workers/app";
import wranglerRaw from "../wrangler.jsonc?raw";
import { TENANT_1_ID } from "../app/lib/constants";
import { tenantsAction } from "../app/lib/server/admin-tenants";
import { D1_FREE_QUERIES_PER_INVOCATION } from "../app/lib/server/d1-limits";
import { meterD1 } from "../app/lib/server/d1-meter";
import { handleGenericManifest } from "../app/lib/server/manifest";
import {
  POSITIVE_TTL_MS,
  clearTenantCache,
} from "../app/lib/server/tenant-resolve";
import { accessEnv, installAccess } from "./support/access-jwt";
import { migrateDb } from "./support/d1";
import { parseWrangler } from "./support/wrangler-config";

// A request that reaches the app answers 200 "app".
vi.mock("react-router", async (orig) => ({
  ...(await orig<typeof import("react-router")>()),
  createRequestHandler: () => async () => new Response("app"),
}));

const raw = parseWrangler(wranglerRaw) as unknown as {
  vars: Record<string, string>;
};
/** PRODUCTION vars exactly as wrangler.jsonc declares them, plus the Access test keys. */
const prod = { ...testEnv, ...raw.vars, ...accessEnv } as Env;
const OLD_HOST = "gallery.381studios.ar";
const ctx = (pending: Promise<unknown>[] = []) =>
  ({
    waitUntil: (p: Promise<unknown>) => void pending.push(p),
    passThroughOnException: () => undefined,
  }) as unknown as ExecutionContext;
const get = (url: string, e: Env = prod) =>
  worker.fetch!(new Request(url) as never, e, ctx());
const setSubdomain = (sub: string) =>
  testEnv.DB.prepare("UPDATE tenants SET subdomain = ?2 WHERE id = ?1")
    .bind(TENANT_1_ID, sub)
    .run();

beforeAll(migrateDb);
beforeEach(() => clearTenantCache());
afterEach(async () => {
  vi.restoreAllMocks();
  await setSubdomain("studio");
  clearTenantCache();
});

describe("T7.13 runbook step 3b: renaming tenant #1 studio -> pato (production vars)", () => {
  it("the owner saves on the old host; studio.shots.ar then 404s and pato.shots.ar serves", async () => {
    const access = await installAccess();
    expect((await get("https://studio.shots.ar/")).status).toBe(200);
    expect((await get(`https://${OLD_HOST}/`)).status).toBe(200);

    const request = await access.as(
      `https://${OLD_HOST}/admin/tenants`,
      "admin@example.com",
      {
        method: "POST",
        body: new URLSearchParams({
          intent: "save",
          id: TENANT_1_ID,
          name: "381 Studios",
          subdomain: "pato",
          customHost: OLD_HOST,
          maxGalleries: "",
        }),
      },
    );
    const r = await tenantsAction(request, prod, TENANT_1_ID);
    expect(r).toMatchObject({ ok: true, intent: "save" });

    // This isolate drops its host cache on save: immediate.
    expect((await get("https://studio.shots.ar/")).status).toBe(404);
    expect((await get("https://pato.shots.ar/")).status).toBe(200);
    // The old host and the callback host are untouched.
    expect((await get(`https://${OLD_HOST}/`)).status).toBe(200);
    expect((await get("https://app.shots.ar/admin")).status).toBe(404);
  });

  it("another isolate (cache not cleared) keeps answering studio for POSITIVE_TTL_MS, then 404s", async () => {
    const t0 = Date.now();
    const now = vi.spyOn(Date, "now").mockReturnValue(t0);
    expect((await get("https://studio.shots.ar/")).status).toBe(200);
    await setSubdomain("pato"); // written by another isolate: no cache clear here
    now.mockReturnValue(t0 + POSITIVE_TTL_MS - 1);
    expect((await get("https://studio.shots.ar/")).status).toBe(200);
    now.mockReturnValue(t0 + POSITIVE_TTL_MS + 1);
    expect((await get("https://studio.shots.ar/")).status).toBe(404);
    expect((await get("https://pato.shots.ar/")).status).toBe(200);
  });
});

describe("T7.13 the scheduled handler with the production vars", () => {
  const run = async (e: Env) => {
    const pending: Promise<unknown>[] = [];
    const m = meterD1(e);
    await worker.scheduled!(
      { cron: "* * * * *", scheduledTime: Date.now() } as never,
      m.env,
      ctx(pending),
    );
    await Promise.all(pending);
    return m.used();
  };
  it("google mode, no connected tenant: runs and stays within the D1 limit", async () => {
    expect(await run(prod)).toBeLessThanOrEqual(D1_FREE_QUERIES_PER_INVOCATION);
  });
  it("tenant #1 connected-by-mock: runs and stays within the D1 limit", async () => {
    // Mock Drive lists every tenant (no network); everything else is production.
    const used = await run({ ...prod, DRIVE_MODE: "mock" } as Env);
    expect(used).toBeLessThanOrEqual(D1_FREE_QUERIES_PER_INVOCATION);
  });
});

describe("T7.13 /img, /dl and the manifest on tenant hosts (production vars)", () => {
  const PATHS = [
    "/img/abc/thumb",
    "/dl/sometoken",
    "/manifest.webmanifest",
    "/api/g/some-slug/manifest.webmanifest",
  ];
  it.each(PATHS)("%s reaches the app on tenant #1's two hosts", async (p) => {
    for (const host of [OLD_HOST, "studio.shots.ar"]) {
      const r = await get(`https://${host}${p}`);
      expect(r.status).toBe(200);
      expect(await r.text()).toBe("app");
    }
  });
  it.each(PATHS)(
    "%s never reaches the app on the callback, unknown or apex-like hosts",
    async (p) => {
      for (const host of ["app.shots.ar", "unknown.shots.ar", "a.b.shots.ar"]) {
        const r = await get(`https://${host}${p}`);
        expect(r.status).toBe(404);
        expect(await r.text()).toBe("Not found");
      }
    },
  );
  it("the generic manifest of tenant #1 is a manifest named after the studio", async () => {
    const res = await handleGenericManifest(
      new Request("https://studio.shots.ar/manifest.webmanifest"),
      prod,
      TENANT_1_ID,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toMatch(
      /^application\/manifest\+json/,
    );
    expect(((await res.json()) as { name: string }).name).toBe(
      raw.vars.STUDIO_NAME,
    );
  });
});
