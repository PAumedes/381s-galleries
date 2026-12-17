import { env } from "cloudflare:test";
import { beforeAll, beforeEach, afterEach, describe, expect, it } from "vitest";
import { oldHostRedirect } from "../app/lib/server/old-host-redirect";
import { clearTenantCache } from "../app/lib/server/tenant-resolve";
import { TENANT_1_ID } from "../app/lib/server/tenant";
import { meterD1 } from "../app/lib/server/d1-meter";
import workerSrc from "../workers/app.ts?raw";
import { migrateDb } from "./support/d1";

const OLD = "gallery.381studios.ar";
const BOB = "20000000-0000-4000-8000-0000000000b0";
const NEW_ORIGIN = "https://studio.shots.ar";

const on = {
  ...env,
  TENANT_BASE_DOMAIN: "shots.ar",
  LEGACY_HOST_REDIRECT: "1",
  PUBLIC_ORIGIN: `https://${OLD}`,
} as Env;
const req = (url: string, init?: RequestInit) => new Request(url, init);

async function setTenant1(sub: string, host: string | null) {
  await env.DB.prepare(
    "UPDATE tenants SET subdomain = ?, custom_host = ? WHERE id = ?",
  )
    .bind(sub, host, TENANT_1_ID)
    .run();
}

beforeAll(async () => {
  await migrateDb();
  await env.DB.prepare("DELETE FROM tenants WHERE id = ?").bind(BOB).run();
  await env.DB.prepare(
    "INSERT INTO tenants (id, subdomain, name, timezone, locale, custom_host) VALUES (?, 'bob', 'Bob', 'UTC', 'es', 'photos.bob.test')",
  )
    .bind(BOB)
    .run();
});
beforeEach(async () => {
  clearTenantCache();
  await setTenant1("studio", OLD);
});
afterEach(async () => {
  await setTenant1("studio", OLD);
});

describe("T7.10 oldHostRedirect: the 308", () => {
  it("GET goes to the same path and query on tenant #1's subdomain", async () => {
    const r = await oldHostRedirect(
      req(`https://${OLD}/some-gallery/photo?x=1&y=%20z&x=2#frag`),
      on,
    );
    expect(r?.status).toBe(308);
    expect(r?.headers.get("Location")).toBe(
      `${NEW_ORIGIN}/some-gallery/photo?x=1&y=%20z&x=2`,
    );
    expect(r?.headers.get("Cache-Control")).toBe("no-store");
    expect(r?.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(await r?.text()).toBe("");
  });
  it("the root keeps its slash and no query adds none", async () => {
    const r = await oldHostRedirect(req(`https://${OLD}/`), on);
    expect(r?.headers.get("Location")).toBe(`${NEW_ORIGIN}/`);
  });
  it("HEAD is redirected too", async () => {
    const r = await oldHostRedirect(
      req(`https://${OLD}/g?a=1`, { method: "HEAD" }),
      on,
    );
    expect(r?.status).toBe(308);
    expect(r?.headers.get("Location")).toBe(`${NEW_ORIGIN}/g?a=1`);
  });
  it("admin and download paths are redirected like any other (no cache)", async () => {
    for (const p of ["/admin", "/dl/tok", "/img/abc/thumb"]) {
      const r = await oldHostRedirect(req(`https://${OLD}${p}`), on);
      expect(r?.headers.get("Location")).toBe(`${NEW_ORIGIN}${p}`);
    }
  });
  it("host case and an explicit port still match", async () => {
    const r = await oldHostRedirect(
      req("https://GALLERY.381studios.ar:443/a"),
      on,
    );
    expect(r?.headers.get("Location")).toBe(`${NEW_ORIGIN}/a`);
  });
  it.each(["POST", "PUT", "PATCH", "DELETE", "OPTIONS"])(
    "%s gets a plain 421, never a redirect",
    async (method) => {
      const r = await oldHostRedirect(
        req(`https://${OLD}/g`, {
          method,
          body: method === "OPTIONS" ? null : "x",
        }),
        on,
      );
      expect(r?.status).toBe(421);
      expect(r?.headers.get("Location")).toBeNull();
      expect(r?.headers.get("Cache-Control")).toBe("no-store");
      expect(r?.headers.get("Content-Type")).toMatch(/^text\/plain/);
    },
  );
});

describe("T7.10 oldHostRedirect: the target comes from our data", () => {
  it("uses the subdomain of the tenants row", async () => {
    await setTenant1("renamed", OLD);
    const r = await oldHostRedirect(req(`https://${OLD}/a`), on);
    expect(r?.headers.get("Location")).toBe("https://renamed.shots.ar/a");
  });
  it("uses the first TENANT_BASE_DOMAIN", async () => {
    const r = await oldHostRedirect(req(`https://${OLD}/a`), {
      ...on,
      TENANT_BASE_DOMAIN: "shots.ar,other.example",
    } as Env);
    expect(r?.headers.get("Location")).toBe(`${NEW_ORIGIN}/a`);
  });
  it("ignores X-Forwarded-Host, Forwarded and a Host header", async () => {
    const r = await oldHostRedirect(
      req(`https://${OLD}/a`, {
        headers: {
          "X-Forwarded-Host": "evil.example",
          Forwarded: "host=evil.example",
          Host: "evil.example",
        },
      }),
      on,
    );
    expect(r?.headers.get("Location")).toBe(`${NEW_ORIGIN}/a`);
  });
  it("a forged forwarded host does not turn another host into the old one", async () => {
    for (const url of [
      "https://studio.shots.ar/a",
      "https://bob.shots.ar/a",
      "https://nobody.example/a",
    ]) {
      const r = await oldHostRedirect(
        req(url, { headers: { "X-Forwarded-Host": OLD, Host: OLD } }),
        on,
      );
      expect(r).toBeNull();
    }
  });
});

describe("T7.10 oldHostRedirect: no open redirect", () => {
  it.each([
    [`https://${OLD}//evil.example/x`, "/evil.example/x"],
    [`https://${OLD}/\\evil.example`, "/evil.example"],
    [`https://${OLD}/\\\\evil.example`, "/evil.example"],
    [`https://${OLD}/..//evil.example`, "/evil.example"],
    [`https://${OLD}///evil.example?a=1`, "/evil.example?a=1"],
    [`https://${OLD}//`, "/"],
  ])(
    "%s is collapsed to one slash and stays on our origin",
    async (url, rest) => {
      const r = await oldHostRedirect(req(url), on);
      expect(r?.status).toBe(308);
      expect(r?.headers.get("Location")).toBe(`${NEW_ORIGIN}${rest}`);
    },
  );
  it.each([
    "/%2F%2Fevil.example",
    "/%5Cevil.example",
    "/@evil.example",
    "/.evil.example",
    "/a?next=//evil.example",
    "/a?next=https://evil.example",
    "/%0d%0aSet-Cookie:%20a=b",
    "/a?x=%0d%0aInjected:%201",
  ])("%s stays on tenant #1's origin, one Location header", async (p) => {
    const r = await oldHostRedirect(req(`https://${OLD}${p}`), on);
    expect(r?.status).toBe(308);
    const loc = r?.headers.get("Location") ?? "";
    expect(new URL(loc).origin).toBe(NEW_ORIGIN);
    expect(loc).not.toMatch(/[\r\n]/);
    expect(r?.headers.get("Set-Cookie")).toBeNull();
    expect(r?.headers.get("Injected")).toBeNull();
  });
});

describe("T7.10 oldHostRedirect: the manifest", () => {
  it("/manifest.webmanifest on the old host is served, not redirected (CORS of installed PWAs)", async () => {
    for (const method of ["GET", "HEAD"]) {
      expect(
        await oldHostRedirect(
          req(`https://${OLD}/manifest.webmanifest`, { method }),
          on,
        ),
      ).toBeNull();
    }
  });
  it("only that exact path", async () => {
    for (const p of ["/manifest.webmanifest/x", "/Manifest.webmanifest"]) {
      const r = await oldHostRedirect(req(`https://${OLD}${p}`), on);
      expect(r?.status).toBe(308);
    }
  });
});

describe("T7.10 oldHostRedirect: who is never redirected", () => {
  it("is off unless the flag is exactly 1, in both modes, with zero queries", async () => {
    for (const flag of [undefined, "", "0", "true", "01", " 1", "1 ", "yes"]) {
      for (const base of ["shots.ar", undefined]) {
        const m = meterD1({
          ...on,
          LEGACY_HOST_REDIRECT: flag,
          TENANT_BASE_DOMAIN: base,
        } as Env);
        expect(
          await oldHostRedirect(req(`https://${OLD}/a`), m.env),
        ).toBeNull();
        expect(m.used()).toBe(0);
      }
    }
  });
  it("flag on in legacy mode (no TENANT_BASE_DOMAIN) does nothing, no query", async () => {
    const m = meterD1({ ...on, TENANT_BASE_DOMAIN: undefined } as Env);
    expect(await oldHostRedirect(req(`https://${OLD}/a`), m.env)).toBeNull();
    expect(m.used()).toBe(0);
  });
  it("a blank TENANT_BASE_DOMAIN fails closed (no redirect, no query)", async () => {
    const m = meterD1({ ...on, TENANT_BASE_DOMAIN: "  " } as Env);
    expect(await oldHostRedirect(req(`https://${OLD}/a`), m.env)).toBeNull();
    expect(m.used()).toBe(0);
  });
  it("tenant subdomain hosts and the apex cost no query and never redirect", async () => {
    const m = meterD1(on);
    for (const h of [
      "studio.shots.ar",
      "bob.shots.ar",
      "shots.ar",
      "www.shots.ar",
    ]) {
      expect(await oldHostRedirect(req(`https://${h}/a`), m.env)).toBeNull();
    }
    expect(m.used()).toBe(0);
  });
  it("another tenant's custom host is not redirected", async () => {
    expect(
      await oldHostRedirect(req("https://photos.bob.test/a"), on),
    ).toBeNull();
  });
  it("an unknown host and a host with a trailing dot are not redirected", async () => {
    expect(
      await oldHostRedirect(req("https://nobody.example/a"), on),
    ).toBeNull();
    expect(await oldHostRedirect(req(`https://${OLD}./a`), on)).toBeNull();
  });
  it("tenant #1 without a custom_host: nothing to redirect", async () => {
    await setTenant1("studio", null);
    expect(await oldHostRedirect(req(`https://${OLD}/a`), on)).toBeNull();
  });
  it("tenant #1's host is the one in the row, not a hard-coded name", async () => {
    await setTenant1("studio", "fotos.example.org");
    expect(await oldHostRedirect(req(`https://${OLD}/a`), on)).toBeNull();
    const r = await oldHostRedirect(req("https://fotos.example.org/a"), on);
    expect(r?.headers.get("Location")).toBe(`${NEW_ORIGIN}/a`);
  });
  it("one query for a cold old host, none for a repeat", async () => {
    const m = meterD1(on);
    await oldHostRedirect(req(`https://${OLD}/a`), m.env);
    await oldHostRedirect(req(`https://${OLD}/b`), m.env);
    expect(m.used()).toBe(1);
  });
});

describe("T7.10 oldHostRedirect: the OAuth callback keeps working", () => {
  const cb = (extra = "") =>
    req(`https://${OLD}/admin/google/callback?code=c&state=s${extra}`);
  it("GET on the fixed callback origin (= the old host) is exempt, no query", async () => {
    const m = meterD1(on);
    expect(await oldHostRedirect(cb(), m.env)).toBeNull();
    expect(m.used()).toBe(0);
  });
  it("also when OAUTH_CALLBACK_ORIGIN names the old host explicitly", async () => {
    const e = {
      ...on,
      PUBLIC_ORIGIN: "https://elsewhere.example",
      OAUTH_CALLBACK_ORIGIN: `https://${OLD}`,
    } as Env;
    expect(await oldHostRedirect(cb(), e)).toBeNull();
  });
  it("is redirected once the callback lives on another host", async () => {
    const e = {
      ...on,
      OAUTH_CALLBACK_ORIGIN: "https://app.shots.ar",
    } as Env;
    const r = await oldHostRedirect(cb(), e);
    expect(r?.status).toBe(308);
  });
  it("only the exact path is exempt", async () => {
    for (const p of [
      "/admin/google/callback/",
      "/ADMIN/google/callback",
      "/admin/google/connect",
    ]) {
      const r = await oldHostRedirect(req(`https://${OLD}${p}?code=c`), on);
      expect(r?.status).toBe(308);
    }
  });
  it("a POST to the callback path is not exempt", async () => {
    const r = await oldHostRedirect(
      req(`https://${OLD}/admin/google/callback`, {
        method: "POST",
        body: "x",
      }),
      on,
    );
    expect(r?.status).toBe(421);
  });
});

describe("T7.10 workers/app.ts wiring", () => {
  const at = (s: string) => workerSrc.indexOf(s);
  it("runs after the legacy redirect and the OAuth callback, before the tenant gate", () => {
    expect(at("oldHostRedirect(")).toBeGreaterThan(at("legacyRedirect("));
    expect(at("oldHostRedirect(")).toBeGreaterThan(
      at("isOAuthCallbackRequest("),
    );
    expect(at("oldHostRedirect(")).toBeLessThan(at("gateTenant("));
  });
});
