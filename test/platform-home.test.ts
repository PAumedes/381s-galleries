import { env as testEnv } from "cloudflare:test";
import { RouterContextProvider } from "react-router";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../workers/app";
import wranglerRaw from "../wrangler.jsonc?raw";
import { TENANT_1_ID } from "../app/lib/constants";
import { apexContext, nonceContext } from "../app/lib/server/context";
import { meterD1 } from "../app/lib/server/d1-meter";
import {
  HOME_STUDIOS_MAX,
  listedStudios,
} from "../app/lib/server/platform-home";
import { getTenantSetting, SETTINGS_KEYS } from "../app/lib/server/settings";
import { gateTenant } from "../app/lib/server/tenant-gate";
import { clearTenantCache } from "../app/lib/server/tenant-resolve";
import { loader as homeLoader } from "../app/routes/home";
import { loader as privacyLoader } from "../app/routes/privacy";
import { setupAction, setupData } from "../app/routes/admin.setup";
import { loader as rootLoader } from "../app/root";
import { migrateDb, resetTables } from "./support/d1";
import { parseWrangler } from "./support/wrangler-config";

// A request that reaches the app answers 200 with what the Worker put in the context.
vi.mock("react-router", async (orig) => {
  const real = await orig<typeof import("react-router")>();
  return {
    ...real,
    createRequestHandler:
      () =>
      async (_: Request, c: import("react-router").RouterContextProvider) => {
        const { apexContext, tenantContext } =
          await import("../app/lib/server/context");
        let tenant: string | null = null;
        try {
          tenant = c.get(tenantContext).id;
        } catch {
          /* no tenant on the request */
        }
        return Response.json({ apex: c.get(apexContext), tenant });
      },
  };
});

const multi = { ...testEnv, TENANT_BASE_DOMAIN: "shots.ar" } as Env;
const ctx = {
  waitUntil: () => undefined,
  passThroughOnException: () => undefined,
} as unknown as ExecutionContext;
const call = (url: string, init?: RequestInit, e: Env = multi) =>
  worker.fetch!(new Request(url, init) as never, e, ctx);

const id = (n: number) =>
  `30000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const run = (sql: string, ...b: unknown[]) =>
  testEnv.DB.prepare(sql)
    .bind(...b)
    .run();
const addTenant = (n: number, sub: string, name: string) =>
  run(
    "INSERT INTO tenants (id, subdomain, name, timezone, locale) VALUES (?1, ?2, ?3, 'UTC', 'es')",
    id(n),
    sub,
    name,
  );
const set = (tenant: string, key: string, value: string) =>
  run(
    "INSERT OR REPLACE INTO settings (tenant_id, key, value) VALUES (?1, ?2, ?3)",
    tenant,
    key,
    value,
  );
const listed = (tenant: string) => set(tenant, "home_listed", "1");
const logoRow = (tenant: string, v: string, key = "logo_on_light") =>
  set(tenant, key, JSON.stringify({ t: "image/png", v }));
const V = "0123456789abcdef";
const putLogo = async (tenant: string, v = V) => {
  await logoRow(tenant, v);
  await testEnv.CACHE.put(`t/${tenant}/brand/logo-on-light-${v}`, "PNGBYTES", {
    customMetadata: { v },
  });
};

beforeAll(migrateDb);
beforeEach(async () => {
  clearTenantCache();
  await resetTables("settings");
  await run("DELETE FROM tenants WHERE id != ?1", TENANT_1_ID);
});

describe("T7.12 gate: the apex is its own thing", () => {
  it.each([
    "https://shots.ar/",
    "https://SHOTS.ar./privacy",
    "https://shots.ar:8443/anything",
  ])("%s is the apex, with no D1 query", async (url) => {
    const m = meterD1(multi);
    expect(await gateTenant(new Request(url), m.env)).toEqual({
      apex: "shots.ar",
    });
    expect(m.used()).toBe(0);
  });
  it("each base domain of a list is its own apex", async () => {
    const two = { ...multi, TENANT_BASE_DOMAIN: "shots.ar,shoots.example" };
    expect(
      await gateTenant(new Request("https://shoots.example/"), two as Env),
    ).toEqual({ apex: "shoots.example" });
  });
  it("legacy single-tenant mode is unchanged: shots.ar is tenant #1", async () => {
    const r = await gateTenant(
      new Request("https://shots.ar/"),
      testEnv as Env,
    );
    expect(r).toMatchObject({ tenant: { id: TENANT_1_ID } });
  });
});

describe("T7.12 Worker on the apex", () => {
  it.each(["/", "/?lang=en", "/privacy", "/privacidad?lang=en"])(
    "%s reaches the app with the apex and NO tenant",
    async (path) => {
      const r = await call(`https://shots.ar${path}`);
      expect(r.status).toBe(200);
      expect(await r.json()).toEqual({ apex: "shots.ar", tenant: null });
    },
  );
  it("HEAD / works too", async () => {
    expect((await call("https://shots.ar/", { method: "HEAD" })).status).toBe(
      200,
    );
  });
  it("carries the site security headers; only the plain URL is indexable", async () => {
    const r = await call("https://shots.ar/");
    expect(r.headers.get("Content-Security-Policy")).toContain(
      "default-src 'self'",
    );
    expect(r.headers.get("X-Frame-Options")).toBe("DENY");
    expect(r.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(r.headers.get("Referrer-Policy")).toBeTruthy();
    expect(r.headers.get("X-Robots-Tag")).toBeNull();
  });
  it.each([
    "/admin",
    "/admin/setup",
    "/admin.data",
    "/admin/google/connect",
    "/admin/google/callback",
    "/admin-assets/x.js",
    "/api/admin/sync",
    "/api/g/boda/manifest.webmanifest",
    "/img/abc/thumb",
    "/dl/token",
    "/brand/logo/on-light",
    "/brand/client-logo/cli",
    "/brand/studio-logo/",
    "/brand/studio-logo/a/b",
    "/manifest.webmanifest",
    "/boda",
    "/cli/boda",
    "/privacy/",
    "/Privacy",
    "//",
    "/_root.data",
    "/__manifest?paths=%2Fadmin",
  ])("%s is the same generic 404 as an unknown host", async (path) => {
    const r = await call(`https://shots.ar${path}`);
    const other = await call(`https://nobody.shots.ar/`);
    expect(r.status).toBe(404);
    expect(await r.text()).toBe(await other.text());
    expect(r.headers.get("Cache-Control")).toBe("no-store");
    expect(r.headers.get("Set-Cookie")).toBeNull();
  });
  it.each(["/", "/privacy", "/brand/studio-logo/ana"])(
    "POST %s is a 404",
    async (path) => {
      const r = await call(`https://shots.ar${path}`, {
        method: "POST",
        body: "x",
      });
      expect(r.status).toBe(404);
    },
  );
  it("tenant subdomains are unchanged: the app, with their tenant and no apex", async () => {
    await addTenant(1, "ana", "Ana");
    for (const path of ["/", "/privacy", "/brand/studio-logo/ana"]) {
      const r = await call(`https://ana.shots.ar${path}`);
      expect(await r.json()).toEqual({ apex: null, tenant: id(1) });
      // Only the studio's "/" is fetchable by search engines, and says no.
      expect(r.headers.get("X-Robots-Tag")).toBe(
        path === "/" ? "noindex" : null,
      );
    }
  });
});

describe("T7.12 listedStudios", () => {
  it("lists only opted-in studios, alphabetically, with link and logo and nothing else", async () => {
    await addTenant(1, "zeta", "zeta fotos");
    await addTenant(2, "alvaro", "Álvaro");
    await addTenant(3, "beto", "Beto");
    await addTenant(4, "oculto", "Oculto");
    await addTenant(5, "raro", "Raro");
    for (const n of [1, 2, 3]) await listed(id(n));
    await set(id(5), "home_listed", "true"); // only "1" opts in
    await set(id(4), SETTINGS_KEYS.googleRefreshToken, "secret");
    await logoRow(id(3), V);
    await logoRow(id(1), V, "logo_on_dark"); // unreadable on a light page
    const r = await listedStudios(multi, "shots.ar");
    expect(r).toEqual([
      { name: "Álvaro", url: "https://alvaro.shots.ar", logo: null },
      {
        name: "Beto",
        url: "https://beto.shots.ar",
        logo: `/brand/studio-logo/beto?v=${V}`,
      },
      { name: "zeta fotos", url: "https://zeta.shots.ar", logo: null },
    ]);
    expect(JSON.stringify(r)).not.toMatch(/30000000|secret|t\//);
  });
  it("uses the studio's own name like its pages do; tenant #1 falls back to STUDIO_NAME", async () => {
    await addTenant(1, "ana", "Row name");
    await listed(id(1));
    await set(id(1), "studio_name", "Ana Fotos");
    await listed(TENANT_1_ID);
    const names = (await listedStudios(multi, "shots.ar")).map((s) => s.name);
    expect(names).toEqual(["381 Studios", "Ana Fotos"]);
  });
  it("a corrupt logo row means name only", async () => {
    await addTenant(1, "ana", "Ana");
    await listed(id(1));
    await set(id(1), "logo_on_light", "{nope");
    expect((await listedStudios(multi, "shots.ar"))[0]!.logo).toBeNull();
  });
  it("a deleted studio is gone, and nobody opted in is an empty list", async () => {
    await addTenant(1, "ana", "Ana");
    expect(await listedStudios(multi, "shots.ar")).toEqual([]);
    await listed(id(1));
    await run("DELETE FROM settings WHERE tenant_id = ?1", id(1));
    await run("DELETE FROM tenants WHERE id = ?1", id(1));
    expect(await listedStudios(multi, "shots.ar")).toEqual([]);
  });
  it("is ONE query however many studios, and capped", async () => {
    for (let n = 1; n <= 60; n++) {
      await addTenant(n, `s${n}`, `Studio ${n}`);
      await listed(id(n));
      await logoRow(id(n), V);
      await set(id(n), "studio_name", `Name ${n}`);
    }
    const m = meterD1(multi);
    expect(await listedStudios(m.env, "shots.ar")).toHaveLength(60);
    expect(m.used()).toBe(1);
    expect(HOME_STUDIOS_MAX).toBeGreaterThanOrEqual(100);
    expect(HOME_STUDIOS_MAX).toBeLessThanOrEqual(1000);
  });
});

describe("T7.12 apex studio logo", () => {
  const get = (path: string, e: Env = multi) =>
    call(`https://shots.ar${path}`, undefined, e);

  it("serves an opted-in studio's logo, inert and briefly cached, in <= 2 queries", async () => {
    await addTenant(1, "ana", "Ana");
    await listed(id(1));
    await putLogo(id(1));
    const m = meterD1(multi);
    const r = await get(`/brand/studio-logo/ana?v=${V}`, m.env);
    expect(r.status).toBe(200);
    expect(await r.text()).toBe("PNGBYTES");
    expect(r.headers.get("Content-Type")).toBe("image/png");
    expect(r.headers.get("Cache-Control")).toBe("public, max-age=300");
    expect(r.headers.get("Content-Security-Policy")).toContain("sandbox");
    expect(r.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(m.used()).toBeLessThanOrEqual(2);
  });
  it("opted out, unknown, or without a logo: the same 404 as anything else", async () => {
    await addTenant(1, "ana", "Ana");
    await putLogo(id(1));
    await addTenant(2, "beto", "Beto");
    await listed(id(2));
    for (const sub of ["ana", "nobody", "beto"]) {
      const r = await get(`/brand/studio-logo/${sub}?v=${V}`);
      expect(r.status, sub).toBe(404);
      expect(await r.text()).toBe("Not found");
      expect(r.headers.get("Cache-Control")).toBe("no-store");
    }
  });
  it.each(["www", "A%20B", "a.b", "%27%20OR%201=1", "x".repeat(40), "%zz"])(
    "an impossible subdomain (%s) costs no query",
    async (sub) => {
      const m = meterD1(multi);
      expect((await get(`/brand/studio-logo/${sub}`, m.env)).status).toBe(404);
      expect(m.used()).toBe(0);
    },
  );
});

const apexCtx = () => {
  const c = new RouterContextProvider();
  c.set(apexContext, "shots.ar");
  c.set(nonceContext, "n");
  return c;
};
const args = (url: string, context: RouterContextProvider) =>
  ({ request: new Request(url), params: {}, context }) as never;

describe("T7.12 loaders on the apex", () => {
  it("root: platform name, no tenant data, zero queries, lang cookie only on ?lang", async () => {
    const r = (await rootLoader(
      args("https://shots.ar/?lang=en", apexCtx()),
    )) as unknown as {
      data: Record<string, unknown>;
      init: { headers: Record<string, string> } | null;
    };
    expect(r.data).toMatchObject({
      lang: "en",
      studioName: "shots.ar",
      origin: "https://shots.ar",
      logo: { onLight: null, onDark: null },
      nonce: "n",
    });
    expect(JSON.stringify(r.init)).toContain("lang=en");
    expect(JSON.stringify(r.data)).not.toMatch(/admin\.setup|381/);
    const plain = (await rootLoader(
      args("https://shots.ar/", apexCtx()),
    )) as unknown as { init: unknown };
    expect(plain.init).toBeFalsy();
  });
  it("home returns the studio list, privacy the platform page without tenant #1's email", async () => {
    await addTenant(1, "ana", "Ana");
    await listed(id(1));
    const h = await homeLoader(args("https://shots.ar/", apexCtx()));
    expect(h).toEqual({
      platform: {
        base: "shots.ar",
        studios: [{ name: "Ana", url: "https://ana.shots.ar", logo: null }],
      },
    });
    const p = (await privacyLoader(
      args("https://shots.ar/privacy", apexCtx()),
    )) as unknown as { data: unknown };
    expect(p.data).toEqual({ contactEmail: null, platform: "shots.ar" });
  });
});

describe("T7.12 Ajustes: show my studio on the platform homepage", () => {
  const e = { ...multi, ALLOW_DEV_ADMIN: "1", DRIVE_MODE: "mock" } as Env;
  const url = "http://localhost:5173/admin/setup";
  const get = () => new Request(url);
  const post = (fields: Record<string, string>) =>
    new Request(url, {
      method: "POST",
      body: new URLSearchParams({ intent: "homeListed", ...fields }),
    });
  const value = (t: string) =>
    getTenantSetting(testEnv as Env, t, "home_listed");

  it("is off by default and names the platform", async () => {
    expect((await setupData(get(), e, TENANT_1_ID)).homeListing).toEqual({
      domain: "shots.ar",
      listed: false,
    });
  });
  it("turns on and off for this tenant only", async () => {
    await addTenant(1, "ana", "Ana");
    expect((await setupAction(post({ listed: "1" }), e, id(1))).ok).toBe(true);
    expect(await value(id(1))).toBe("1");
    expect(await value(TENANT_1_ID)).toBeUndefined();
    expect((await setupData(get(), e, id(1))).homeListing?.listed).toBe(true);
    expect((await setupAction(post({}), e, id(1))).ok).toBe(true);
    expect(await value(id(1))).toBeUndefined();
  });
  it("single-tenant mode: not offered, and the post does nothing", async () => {
    const legacy = { ...e, TENANT_BASE_DOMAIN: undefined } as Env;
    expect(
      (await setupData(get(), legacy, TENANT_1_ID)).homeListing,
    ).toBeUndefined();
    const r = await setupAction(post({ listed: "1" }), legacy, TENANT_1_ID);
    expect(r.ok).toBe(false);
    expect(await value(TENANT_1_ID)).toBeUndefined();
  });
  it("needs the admin", async () => {
    const no = { ...e, ALLOW_DEV_ADMIN: "0" } as Env;
    const r = await setupAction(post({ listed: "1" }), no, TENANT_1_ID).catch(
      (x) => x,
    );
    expect((r as Response).status).toBe(401);
    expect(await value(TENANT_1_ID)).toBeUndefined();
  });
});

describe("T7.12 wrangler.jsonc", () => {
  it("routes the apex as a zone route, never a custom domain", () => {
    const routes = parseWrangler(wranglerRaw).routes;
    expect(routes).toContainEqual({
      pattern: "shots.ar/*",
      zone_name: "shots.ar",
    });
  });
});
