import { env } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../workers/app";
import { clearTenantCache } from "../app/lib/server/tenant-resolve";
import { migrateDb } from "./support/d1";

// The React Router build does not exist in tests: a request that reaches the
// app answers 200 "app", so "served" and "redirected" are told apart.
vi.mock("react-router", async (orig) => ({
  ...(await orig<typeof import("react-router")>()),
  createRequestHandler: () => async () => new Response("app"),
}));

const OLD = "gallery.381studios.ar";
const on = {
  ...env,
  TENANT_BASE_DOMAIN: "shots.ar",
  LEGACY_HOST_REDIRECT: "1",
  PUBLIC_ORIGIN: `https://${OLD}`,
} as Env;
const ctx = {
  waitUntil: () => undefined,
  passThroughOnException: () => undefined,
} as unknown as ExecutionContext;
const call = (url: string, e: Env = on, init?: RequestInit) =>
  worker.fetch!(new Request(url, init) as never, e, ctx);

beforeAll(migrateDb);
beforeEach(() => clearTenantCache());

describe("T7.10 the Worker's fetch handler, flag on", () => {
  it("the old host answers 308 to tenant #1's subdomain", async () => {
    const r = await call(`https://${OLD}/some-gallery?x=1`);
    expect(r.status).toBe(308);
    expect(r.headers.get("Location")).toBe(
      "https://studio.shots.ar/some-gallery?x=1",
    );
  });
  it("the subdomain is served (no redirect)", async () => {
    const r = await call("https://studio.shots.ar/some-gallery");
    expect(r.status).toBe(200);
    expect(await r.text()).toBe("app");
    expect(r.headers.get("Location")).toBeNull();
  });
  it("the manifest of the old host is served too", async () => {
    const r = await call(`https://${OLD}/manifest.webmanifest`);
    expect(r.status).toBe(200);
    expect(await r.text()).toBe("app");
    expect(r.headers.get("Location")).toBeNull();
  });
  it("the OAuth callback on the old host is not redirected", async () => {
    const r = await call(
      `https://${OLD}/admin/google/callback?code=c&state=bad`,
    );
    expect(r.status).not.toBe(308);
    expect(r.headers.get("Location") ?? "").not.toContain("shots.ar");
    expect(await r.text()).not.toBe("app");
  });
  it("an unknown host is a 404", async () => {
    expect((await call("https://nobody.example/a")).status).toBe(404);
  });
  it("flag off: the old host is served, not redirected", async () => {
    const r = await call(`https://${OLD}/some-gallery`, {
      ...on,
      LEGACY_HOST_REDIRECT: undefined,
    } as Env);
    expect(r.status).toBe(200);
    expect(await r.text()).toBe("app");
  });
});
