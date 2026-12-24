import { env as testEnv } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../workers/app";
import wranglerRaw from "../wrangler.jsonc?raw";
import {
  oauthCallbackOrigin,
  oauthRedirectUri,
} from "../app/lib/server/oauth-origin";
import { isOAuthCallbackRequest } from "../app/lib/server/google-oauth-callback";
import { classifyHost, parseBaseDomains } from "../app/lib/server/tenant-host";
import { clearTenantCache } from "../app/lib/server/tenant-resolve";
import { migrateDb } from "./support/d1";
import { parseWrangler } from "./support/wrangler-config";

// The React Router build does not exist in tests: a request that reaches the
// app answers 200 "app", so the handlers can be told apart.
vi.mock("react-router", async (orig) => ({
  ...(await orig<typeof import("react-router")>()),
  createRequestHandler: () => async () => new Response("app"),
}));

const raw = parseWrangler(wranglerRaw) as unknown as {
  routes: { pattern: string; custom_domain?: boolean; zone_name?: string }[];
  vars: Record<string, string>;
};
/** The production vars exactly as wrangler.jsonc declares them. */
const prod = { ...testEnv, ...raw.vars } as Env;
const ctx = {
  waitUntil: () => undefined,
  passThroughOnException: () => undefined,
} as unknown as ExecutionContext;
const call = (url: string, init?: RequestInit) =>
  worker.fetch!(new Request(url, init) as never, prod, ctx);

beforeAll(migrateDb);
beforeEach(() => clearTenantCache());

describe("T7.9 the test baseline", () => {
  it("runs in legacy single-tenant mode although wrangler.jsonc sets the multi-tenant vars", () => {
    expect(testEnv).not.toHaveProperty("TENANT_BASE_DOMAIN");
    expect(testEnv).not.toHaveProperty("OAUTH_CALLBACK_ORIGIN");
  });
});

describe("T7.9 PR multi-cuenta: wrangler.jsonc declares", () => {
  it("keeps both existing custom-domain routes untouched", () => {
    expect(raw.routes.slice(0, 2)).toEqual([
      { pattern: "gallery.381studios.ar", custom_domain: true },
      { pattern: "session.381studios.ar", custom_domain: true },
    ]);
  });
  it("adds exactly the three shots.ar zone routes", () => {
    expect(raw.routes.slice(2)).toEqual([
      { pattern: "*.shots.ar/*", zone_name: "shots.ar" },
      { pattern: "app.shots.ar/*", zone_name: "shots.ar" },
      { pattern: "shots.ar/*", zone_name: "shots.ar" },
    ]);
  });
  it("sets TENANT_BASE_DOMAIN and OAUTH_CALLBACK_ORIGIN", () => {
    expect(raw.vars.TENANT_BASE_DOMAIN).toBe("shots.ar");
    expect(raw.vars.OAUTH_CALLBACK_ORIGIN).toBe("https://app.shots.ar");
  });
  it("does not yet set LEGACY_HOST_REDIRECT or TOKEN_V2_TENANT1 (steps 7 and 8)", () => {
    expect(raw.vars).not.toHaveProperty("LEGACY_HOST_REDIRECT");
    expect(raw.vars).not.toHaveProperty("TOKEN_V2_TENANT1");
  });
  it("the values are what the code accepts", () => {
    expect(parseBaseDomains(raw.vars.TENANT_BASE_DOMAIN)).toEqual(["shots.ar"]);
    const req = new Request("https://app.shots.ar/admin/google/callback");
    expect(oauthCallbackOrigin(prod, req)).toBe("https://app.shots.ar");
    expect(oauthRedirectUri(prod, req)).toBe(
      "https://app.shots.ar/admin/google/callback",
    );
    expect(classifyHost("app.shots.ar", ["shots.ar"]).kind).toBe("reserved");
    expect(
      classifyHost("*.shots.ar".replace("*", "x"), ["shots.ar"]).kind,
    ).toBe("label");
  });
});

describe("T7.9 production behaviour with the real vars", () => {
  it("the callback host + path is the OAuth callback; other paths there are not", () => {
    const get = (u: string, m = "GET") =>
      isOAuthCallbackRequest(new Request(u, { method: m }), prod);
    expect(get("https://app.shots.ar/admin/google/callback?code=c")).toBe(true);
    expect(get("https://app.shots.ar/admin")).toBe(false);
    expect(get("https://studio.shots.ar/admin/google/callback")).toBe(false);
    expect(get("https://gallery.381studios.ar/admin/google/callback")).toBe(
      false,
    );
  });
  it("gallery.381studios.ar (tenant #1 custom_host) is served by the app", async () => {
    const r = await call("https://gallery.381studios.ar/");
    expect(r.status).toBe(200);
    expect(await r.text()).toBe("app");
  });
  it("studio.shots.ar (tenant #1 subdomain) is served by the app", async () => {
    const r = await call("https://studio.shots.ar/");
    expect(r.status).toBe(200);
    expect(await r.text()).toBe("app");
  });
  it("session.381studios.ar still 301s to PUBLIC_ORIGIN (tenant #1's new address: one hop)", async () => {
    const r = await call("https://session.381studios.ar/x?y=1");
    expect(r.status).toBe(301);
    expect(r.headers.get("Location")).toBe("https://pato.shots.ar/x?y=1");
  });
  it.each([
    "https://app.shots.ar/anything",
    "https://app.shots.ar/admin",
    "https://shots.ar/admin",
    "https://unknown.shots.ar/",
    "https://a.b.shots.ar/",
  ])("%s is the generic 404, never the app", async (url) => {
    const r = await call(url);
    expect(r.status).toBe(404);
    expect(await r.text()).toBe("Not found");
  });
  it("the callback on app.shots.ar reaches the callback handler, not the app or the gate 404", async () => {
    const r = await call(
      "https://app.shots.ar/admin/google/callback?code=c&state=bad",
    );
    expect(r.status).toBe(400);
  });
  it("the old host does not redirect (LEGACY_HOST_REDIRECT is unset)", async () => {
    const r = await call("https://gallery.381studios.ar/some-gallery");
    expect(r.headers.get("Location")).toBeNull();
  });
});
