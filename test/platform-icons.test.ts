import { env as testEnv } from "cloudflare:test";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { createRoutesStub, RouterContextProvider } from "react-router";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../workers/app";
import wranglerRaw from "../wrangler.jsonc?raw";
import { apexContext, nonceContext } from "../app/lib/server/context";
import { clearTenantCache } from "../app/lib/server/tenant-resolve";
import { Layout, loader as rootLoader } from "../app/root";
import { migrateDb } from "./support/d1";

const app = vi.hoisted(() => vi.fn(async () => new Response("app")));
vi.mock("react-router", async (orig) => ({
  ...(await orig<typeof import("react-router")>()),
  createRequestHandler: () => app,
}));

const NEW = ["/shots-icon.svg", "/shots-icon.ico", "/shots-icon-180.png"];
const assets = vi.fn(
  async (r: Request) => new Response(`asset ${new URL(r.url).pathname}`),
);
const multi = {
  ...testEnv,
  TENANT_BASE_DOMAIN: "shots.ar",
  ASSETS: { fetch: assets },
} as unknown as Env;
const ctx = {
  waitUntil: () => undefined,
  passThroughOnException: () => undefined,
} as unknown as ExecutionContext;
const call = (url: string, init?: RequestInit, e: Env = multi) =>
  worker.fetch!(new Request(url, init) as never, e, ctx);

beforeAll(migrateDb);
beforeEach(() => {
  clearTenantCache();
  assets.mockClear();
  app.mockClear();
});

// Existing public/ files outside run_worker_first (/favicon.svg, /icons/*) are
// served by Static Assets on every host, the apex too: accepted (PLAN.md T7.12).
describe("apex icon: the Worker on the apex", () => {
  it.each([...NEW, ...NEW.map((p) => `${p}?v=2`)])(
    "serves %s from the static assets",
    async (path) => {
      const r = await call(`https://shots.ar${path}`);
      expect(await r.text()).toBe(`asset ${path.split("?")[0]}`);
    },
  );
  it.each([
    ["/favicon.ico", "/shots-icon.ico"],
    ["/favicon.ico?v=2", "/shots-icon.ico"],
    ["/apple-touch-icon.png", "/shots-icon-180.png"],
  ])("answers the root probe %s with %s", async (probe, file) => {
    for (const host of ["shots.ar", "SHOTS.ar."]) {
      const r = await call(`https://${host}${probe}`);
      expect(await r.text()).toBe(`asset ${file}`);
    }
  });
  it("keeps HEAD and conditional headers on the swapped request", async () => {
    await call("https://shots.ar/favicon.ico", {
      method: "HEAD",
      headers: { "If-None-Match": '"x"' },
    });
    const sent = assets.mock.calls[0]![0];
    expect(sent.method).toBe("HEAD");
    expect(sent.headers.get("If-None-Match")).toBe('"x"');
  });
  it.each([
    "/shots-icon.png",
    "/shots-icon.svg/",
    "/SHOTS-ICON.SVG",
    "/a/shots-icon.svg",
    "/favicon.ico/",
    "/apple-touch-icon-precomposed.png",
  ])("still 404s %s without touching the assets", async (path) => {
    expect((await call(`https://shots.ar${path}`)).status).toBe(404);
    expect(assets).not.toHaveBeenCalled();
  });
  it.each([...NEW, "/favicon.ico", "/apple-touch-icon.png"])(
    "POST %s is a 404",
    async (path) => {
      const r = await call(`https://shots.ar${path}`, {
        method: "POST",
        body: "x",
      });
      expect(r.status).toBe(404);
      expect(assets).not.toHaveBeenCalled();
    },
  );
});

describe("apex icon: every other host keeps its root icons", () => {
  it.each([
    "pato.shots.ar",
    "app.shots.ar",
    "nobody.shots.ar",
    "gallery.381studios.ar",
    "session.381studios.ar",
  ])("%s gets the untouched asset request", async (host) => {
    for (const path of ["/favicon.ico", "/apple-touch-icon.png"]) {
      const r = await call(`https://${host}${path}`);
      expect(r.status).toBe(200);
      expect(await r.text()).toBe(`asset ${path}`);
    }
    expect(app).not.toHaveBeenCalled();
  });
  it("single-tenant mode: shots.ar is a studio like any host", async () => {
    const legacy = { ...multi, TENANT_BASE_DOMAIN: undefined } as Env;
    const r = await call("https://shots.ar/favicon.ico", undefined, legacy);
    expect(await r.text()).toBe("asset /favicon.ico");
  });
  it("Static Assets runs the Worker first for both root probes", () => {
    const list = /"run_worker_first":\s*\[([^\]]*)\]/.exec(wranglerRaw)![1]!;
    expect(list).toContain('"/favicon.ico"');
    expect(list).toContain('"/apple-touch-icon.png"');
  });
});

const head = (data: unknown) => {
  const Stub = createRoutesStub([
    {
      id: "root",
      path: "/",
      Component: () => createElement(Layout, null, "x"),
    },
  ]);
  const html = renderToString(
    createElement(Stub, {
      hydrationData: { loaderData: { root: data } },
    }),
  );
  return [...html.matchAll(/<link [^>]*rel="(?:icon|apple-touch-icon)"[^>]*>/g)]
    .map((m) => /href="([^"]*)"/.exec(m[0])![1])
    .join();
};
const STUDIO = "/favicon.svg,/favicon.ico,/apple-touch-icon.png";

describe("apex icon: page head", () => {
  it("apex pages link the shots.ar icons", async () => {
    const context = new RouterContextProvider();
    context.set(apexContext, "shots.ar");
    context.set(nonceContext, "n");
    const r = (await rootLoader({
      request: new Request("https://shots.ar/privacy"),
      params: {},
      context,
    } as never)) as unknown as { data: unknown };
    // Versioned, so browsers drop the icon they cached before.
    expect(head(r.data)).toBe(NEW.map((p) => `${p}?v=2`).join());
  });
  it("studio pages keep their icons, also without loader data", () => {
    expect(head({ lang: "es", studioName: "Ana" })).toBe(STUDIO);
    expect(head(undefined)).toBe(STUDIO);
  });
});
