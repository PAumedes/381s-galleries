import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { gateTenant } from "../app/lib/server/tenant-gate";
import { clearTenantCache } from "../app/lib/server/tenant-resolve";
import { TENANT_1_ID } from "../app/lib/server/tenant";
import { meterD1 } from "../app/lib/server/d1-meter";
import workerSrc from "../workers/app.ts?raw";
import { migrateDb } from "./support/d1";

const ALICE = "20000000-0000-4000-8000-00000000000a";
const multi = { ...env, TENANT_BASE_DOMAIN: "shots.ar" } as Env;
const req = (url: string, init?: RequestInit) => new Request(url, init);

beforeAll(async () => {
  await migrateDb();
  await env.DB.prepare("DELETE FROM tenants WHERE id = ?").bind(ALICE).run();
  await env.DB.prepare(
    "INSERT INTO tenants (id, subdomain, name, timezone, locale) VALUES (?, 'gate-alice', 'Alice', 'UTC', 'es')",
  )
    .bind(ALICE)
    .run();
});
beforeEach(() => clearTenantCache());

describe("T7.1 gateTenant: legacy mode is a strict no-op", () => {
  it.each([
    "https://gallery.381studios.ar/",
    "https://gallery.381studios.ar/some-gallery?x=1",
    "https://gallery.381studios.ar/admin",
    "https://gallery.381studios.ar/img/abc/thumb",
    "https://nobody.shots.ar/",
    "https://www.shots.ar/",
    "https://shots.ar/",
    "https://anything.example.com/dl/tok",
    "http://localhost:5173/",
  ])("%s: tenant #1, no response, zero D1 queries", async (url) => {
    const m = meterD1(env);
    const r = await gateTenant(req(url), m.env);
    expect(r).toMatchObject({ tenant: { id: TENANT_1_ID } });
    expect("response" in r).toBe(false);
    expect(m.used()).toBe(0);
  });
  it("ignores X-Forwarded-Host and any tenant-looking header", async () => {
    const r = await gateTenant(
      req("https://gallery.381studios.ar/", {
        headers: {
          "X-Forwarded-Host": "gate-alice.shots.ar",
          Host: "gate-alice.shots.ar",
        },
      }),
      env,
    );
    expect(r).toMatchObject({ tenant: { id: TENANT_1_ID } });
  });
});

describe("T7.1 gateTenant: multi-tenant mode", () => {
  it("a blank TENANT_BASE_DOMAIN answers 404 everywhere (never legacy)", async () => {
    const r = await gateTenant(req("https://gallery.381studios.ar/"), {
      ...env,
      TENANT_BASE_DOMAIN: " ",
    } as Env);
    expect("response" in r && r.response.status).toBe(404);
  });
  it("a known subdomain yields its tenant", async () => {
    const r = await gateTenant(req("https://gate-alice.shots.ar/x"), multi);
    expect(r).toMatchObject({ tenant: { id: ALICE } });
  });
  it("X-Forwarded-Host is ignored (cannot pick a tenant, cannot hide an unknown host)", async () => {
    const spoof = { "X-Forwarded-Host": "gate-alice.shots.ar" };
    const r = await gateTenant(
      req("https://nobody.shots.ar/", { headers: spoof }),
      multi,
    );
    expect("response" in r && r.response.status).toBe(404);
    const r2 = await gateTenant(
      req("https://gate-alice.shots.ar/", {
        headers: { "X-Forwarded-Host": "nobody.shots.ar" },
      }),
      multi,
    );
    expect(r2).toMatchObject({ tenant: { id: ALICE } });
  });
  it.each([
    "https://nobody.shots.ar/",
    "https://a.b.shots.ar/",
    "https://shots.ar.evil.com/",
    "https://evilshots.ar/",
    "https://other.example.net/admin",
    "https://www.shots.ar/",
    "https://admin.shots.ar/admin",
    "https://shots.ar/",
    "https://xn--lice-9qa.shots.ar/",
    "https://nobody.shots.ar./",
  ])("%s is a generic 404, no-store, no leak", async (url) => {
    const r = await gateTenant(req(url), multi);
    if (!("response" in r)) throw new Error("expected a response");
    const res = r.response;
    expect(res.status).toBe(404);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(res.headers.get("Content-Type")).toMatch(/^text\/plain/);
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("Content-Security-Policy")).toBeTruthy();
    expect(res.headers.get("Set-Cookie")).toBeNull();
    const body = await res.text();
    expect(body).toBe("Not found");
  });
  it("the 404 body and headers are the same for every unknown host, existing tenants never named", async () => {
    const bodies = new Set<string>();
    const heads = new Set<string>();
    for (const h of [
      "nobody.shots.ar",
      "www.shots.ar",
      "shots.ar",
      "x.y.shots.ar",
      "evil.example",
    ]) {
      const r = await gateTenant(req(`https://${h}/`), multi);
      if (!("response" in r)) throw new Error("expected a response");
      bodies.add(await r.response.text());
      const hs = [...r.response.headers].filter(
        ([k]) => k.toLowerCase() !== "content-security-policy",
      );
      heads.add(JSON.stringify(hs));
    }
    expect(bodies.size).toBe(1);
    expect(heads.size).toBe(1);
    expect([...bodies][0]).not.toMatch(/gate-alice|Alice|381/);
  });
  it("answers any method with the same 404 (no 405, no body for HEAD)", async () => {
    const r = await gateTenant(
      req("https://nobody.shots.ar/", { method: "POST", body: "x" }),
      multi,
    );
    expect("response" in r && r.response.status).toBe(404);
    const h = await gateTenant(
      req("https://nobody.shots.ar/", { method: "HEAD" }),
      multi,
    );
    expect("response" in h && h.response.status).toBe(404);
  });
  it("makes one D1 query for a cold host and none for a repeat", async () => {
    const m = meterD1(multi);
    await gateTenant(req("https://gate-alice.shots.ar/"), m.env);
    await gateTenant(req("https://gate-alice.shots.ar/other"), m.env);
    expect(m.used()).toBe(1);
  });
});

describe("T7.1 workers/app.ts wiring", () => {
  const at = (s: string) => workerSrc.indexOf(s);
  it("gates the tenant after the legacy redirect and before everything that touches D1", () => {
    expect(at("gateTenant(")).toBeGreaterThan(at("legacyRedirect("));
    expect(at("gateTenant(")).toBeLessThan(at("adminAssetResponse("));
    expect(at("gateTenant(")).toBeLessThan(at("requestHandler("));
  });
  it("puts the tenant on the request context", () => {
    expect(workerSrc).toMatch(/context\.set\(tenantContext, /);
  });
  it("does not read forwarded-host headers", () => {
    expect(workerSrc.toLowerCase()).not.toContain("x-forwarded");
  });
});
