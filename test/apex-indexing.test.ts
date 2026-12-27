import { env as testEnv } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import worker from "../workers/app";
import { PLATFORM_ICONS, STUDIO_ICONS } from "../app/lib/icons";
import { publicMessages } from "../app/i18n/dictionaries";
import { meterD1 } from "../app/lib/server/d1-meter";
import { meta as homeMeta } from "../app/routes/home";
import { meta as privacyMeta } from "../app/routes/privacy";
import { clearTenantCache } from "../app/lib/server/tenant-resolve";
import { migrateDb } from "./support/d1";

// The app answers with the status the test asks for, so error pages can be checked.
vi.mock("react-router", async (orig) => ({
  ...(await orig<typeof import("react-router")>()),
  createRequestHandler: () => async (request: Request) =>
    new Response("page", {
      status: Number(request.headers.get("x-test-status") ?? 200),
    }),
}));

const multi = {
  ...testEnv,
  TENANT_BASE_DOMAIN: "shots.ar",
  LEGACY_HOSTS: "session.381studios.ar",
  PUBLIC_ORIGIN: "https://pato.shots.ar",
} as Env;
const single = { ...testEnv, TENANT_BASE_DOMAIN: undefined } as Env;
const ctx = {
  waitUntil: () => undefined,
  passThroughOnException: () => undefined,
} as unknown as ExecutionContext;
const call = (url: string, e: Env = multi, init?: RequestInit) =>
  worker.fetch!(new Request(url, init) as never, e, ctx);

const ENGINES = ["Googlebot", "Googlebot-Image", "Bingbot"];
const OTHERS = ["GPTBot", "CCBot", "facebookexternalhit", "AhrefsBot"];

/** Today's static public/robots.txt, byte for byte. */
const CLOSED = "User-agent: *\nDisallow: /\n";
const robots = async (url: string, e: Env = multi) => {
  const r = await call(url, e);
  return { r, body: await r.text() };
};

/** The rules of the group naming `agent`, else of `*` (the only one it obeys). */
function group(txt: string, agent: string): string[] {
  const groups = txt
    .trim()
    .split("\n\n")
    .map((g) => g.split("\n"));
  const named = (name: string) =>
    groups.find((g) => g.includes(`User-agent: ${name}`));
  return named(agent) ?? named("*") ?? [];
}

/** Google's matching: longest rule wins, Allow wins a tie, `$` anchors the end. */
function allowed(txt: string, pathAndQuery: string, agent = "Googlebot") {
  let best = { length: -1, allow: true };
  for (const line of group(txt, agent)) {
    const m = /^(Allow|Disallow): (.+)$/.exec(line);
    if (!m) continue;
    const [, kind, rule] = m as unknown as [string, string, string];
    const end = rule.endsWith("$");
    const pattern = (end ? rule.slice(0, -1) : rule)
      .split("*")
      .map((s) => s.replace(/[.?+^${}()|[\]\\]/g, "\\$&"))
      .join(".*");
    if (!new RegExp(`^${pattern}${end ? "$" : ""}`).test(pathAndQuery))
      continue;
    const allow = kind === "Allow";
    if (rule.length > best.length || (rule.length === best.length && allow))
      best = { length: rule.length, allow };
  }
  return best.allow;
}

describe("T7.14 robots.txt", () => {
  it("is not a static asset (it would be served before the Worker, on every host)", () => {
    expect(Object.keys(import.meta.glob("../public/robots.txt"))).toEqual([]);
  });

  it.each([
    "https://app.shots.ar/robots.txt",
    "https://www.shots.ar/robots.txt",
    "https://a.b.shots.ar/robots.txt",
    "https://gallery.381studios.ar/robots.txt",
    "https://session.381studios.ar/robots.txt",
    "https://shots.ar.evil.example/robots.txt",
    "https://evilshots.ar/robots.txt",
  ])("%s is exactly today's file, with no D1 query", async (url) => {
    const m = meterD1(multi);
    const { r, body } = await robots(url, m.env);
    expect(r.status).toBe(200);
    expect(body).toBe(CLOSED);
    expect(r.headers.get("Content-Type")).toBe("text/plain; charset=utf-8");
    expect(r.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(m.used()).toBe(0);
  });

  it.each([
    ["single-tenant mode", single],
    ["a blank base domain", { ...multi, TENANT_BASE_DOMAIN: " " } as Env],
    ["a junk base domain", { ...multi, TENANT_BASE_DOMAIN: "shots" } as Env],
    ["a studio that is a legacy host", { ...multi, LEGACY_HOSTS: "shots.ar" }],
    ["an apex that is a legacy host", { ...multi, LEGACY_HOSTS: "shots.ar" }],
  ])("fails closed with %s", async (name, e) => {
    const host = name.startsWith("a studio") ? "pato.shots.ar" : "shots.ar";
    const env = host === "shots.ar" ? e : ({ ...e, LEGACY_HOSTS: host } as Env);
    expect((await robots(`https://${host}/robots.txt`, env as Env)).body).toBe(
      CLOSED,
    );
  });

  it.each([
    "https://shots.ar/robots.txt",
    "https://SHOTS.ar./robots.txt",
    "https://shots.ar/robots.txt?x=1",
  ])("%s opens the homepage, privacy and what renders them", async (url) => {
    const { r, body } = await robots(url);
    expect(r.status).toBe(200);
    for (const path of [
      "/",
      "/privacy",
      "/assets/root-abc123.js",
      "/assets/app-abc123.css",
      "/assets/montserrat-latin.woff2",
      "/brand/studio-logo/ana?v=0123456789abcdef",
      "/favicon.ico",
      "/favicon.svg",
      "/apple-touch-icon.png",
      "/shots-icon.svg",
      "/shots-icon-180.png",
    ])
      for (const agent of ENGINES)
        expect(allowed(body, path, agent), `${agent} ${path}`).toBe(true);
    for (const path of [
      "/?lang=en",
      "/?",
      "/?utm=x",
      "/privacy?lang=en",
      "/privacy/",
      "/privacy-x",
      "/privacidad",
      "/admin",
      "/admin/setup",
      "/admin-assets/x.js",
      "/api/admin/sync",
      "/img/abc/thumb",
      "/dl/token",
      "/brand/logo/on-light",
      "/brand/client-logo/cli",
      "/boda",
      "/index.html",
    ])
      for (const agent of ENGINES)
        expect(allowed(body, path, agent), `${agent} ${path}`).toBe(false);
    for (const agent of OTHERS)
      for (const path of ["/", "/privacy", "/assets/root.js"])
        expect(allowed(body, path, agent), `${agent} ${path}`).toBe(false);
  });

  it.each(["pato.shots.ar", "ANA.shots.ar.", "nobody.shots.ar"])(
    "studio host %s: the engines may fetch exactly / (to read its noindex)",
    async (host) => {
      const m = meterD1(multi);
      const { body } = await robots(`https://${host}/robots.txt`, m.env);
      expect(m.used()).toBe(0);
      for (const agent of ENGINES) {
        expect(allowed(body, "/", agent), agent).toBe(true);
        for (const path of [
          "/?lang=en",
          "/privacy",
          "/boda",
          "/assets/root.js",
          "/brand/logo/on-light",
          "/favicon.ico",
          "/robots",
          "//",
          "/_root.data",
        ])
          expect(allowed(body, path, agent), path).toBe(false);
      }
      for (const agent of OTHERS)
        expect(allowed(body, "/", agent), agent).toBe(false);
    },
  );
});

describe("T7.14 studio homepages are fetchable but never indexable", () => {
  const tag = async (url: string, init?: RequestInit, e: Env = multi) =>
    (await call(url, e, init)).headers.get("X-Robots-Tag");
  const addAna = () =>
    testEnv.DB.prepare(
      "INSERT OR IGNORE INTO tenants (id, subdomain, name, timezone, locale) VALUES ('40000000-0000-4000-8000-000000000001', 'ana', 'Ana', 'UTC', 'es')",
    ).run();

  it.each(["200", "301", "302", "404", "500"])(
    "a %s answer of / says noindex",
    async (status) => {
      await migrateDb();
      await addAna();
      clearTenantCache();
      for (const url of ["https://ana.shots.ar/", "https://ana.shots.ar/?x=1"])
        expect(
          await tag(url, { headers: { "x-test-status": status } }),
          url,
        ).toBe("noindex");
    },
  );
  it.each(["HEAD", "POST"])("%s / too", async (method) => {
    await migrateDb();
    await addAna();
    clearTenantCache();
    expect(await tag("https://ana.shots.ar/", { method })).toBe("noindex");
  });
  it("so does the generic 404 of an unknown studio", async () => {
    await migrateDb();
    clearTenantCache();
    const r = await call("https://nobody.shots.ar/");
    expect(r.status).toBe(404);
    expect(r.headers.get("X-Robots-Tag")).toBe("noindex");
  });
  it("and the retryable answer when the database fails", async () => {
    clearTenantCache();
    const broken = {
      ...multi,
      DB: {
        prepare: () => {
          throw new Error("D1 down");
        },
      },
    } as unknown as Env;
    const r = await call("https://zoe.shots.ar/", broken);
    expect(r.status).toBe(503);
    expect(r.headers.get("X-Robots-Tag")).toBe("noindex");
  });
  it.each([
    "https://app.shots.ar/",
    "https://gallery.381studios.ar/",
    "https://ana.shots.ar/privacy",
  ])("%s is unchanged (no header added)", async (url) => {
    await migrateDb();
    await addAna();
    clearTenantCache();
    expect(await tag(url)).toBeNull();
  });
  it("single-tenant mode is unchanged", async () => {
    expect(await tag("https://ana.shots.ar/", undefined, single)).toBeNull();
  });
});

describe("T7.14 X-Robots-Tag on the apex", () => {
  const tag = async (path: string, init?: RequestInit) =>
    (await call(`https://shots.ar${path}`, multi, init)).headers.get(
      "X-Robots-Tag",
    );

  it.each(["/", "/privacy"])("%s is indexable (GET and HEAD)", async (path) => {
    expect(await tag(path)).toBeNull();
    expect(await tag(path, { method: "HEAD" })).toBeNull();
  });
  it.each([
    "/?lang=en",
    "/?utm_source=x",
    "/privacy?lang=en",
    "/privacidad",
    "/privacidad?lang=en",
  ])("%s is noindex", async (path) => {
    expect(await tag(path)).toBe("noindex");
  });
  it("replies made before React Router are noindex, except images", async () => {
    await migrateDb();
    expect(await tag("/admin")).toBe("noindex");
    expect(await tag("/brand/studio-logo/nobody")).toBe("noindex");
    expect(await tag("/", { method: "POST" })).toBe("noindex");
  });
  it.each(["404", "500"])("a %s answer is noindex", async (status) => {
    for (const path of ["/", "/privacy"])
      expect(await tag(path, { headers: { "x-test-status": status } })).toBe(
        "noindex",
      );
  });
});

describe("T7.14 the apex icons stay served and crawlable", () => {
  const assets = {
    ...multi,
    ASSETS: {
      fetch: async (r: Request) =>
        new Response(new URL(r.url).pathname, {
          headers: { "Content-Type": "image/x-icon" },
        }),
    },
  } as unknown as Env;

  it.each([
    [PLATFORM_ICONS.svg, PLATFORM_ICONS.svg],
    [PLATFORM_ICONS.ico, PLATFORM_ICONS.ico],
    [PLATFORM_ICONS.touch, PLATFORM_ICONS.touch],
    [STUDIO_ICONS.ico, PLATFORM_ICONS.ico],
    [STUDIO_ICONS.touch, PLATFORM_ICONS.touch],
  ])(
    "%s answers %s, indexable, and Googlebot may fetch it",
    async (path, file) => {
      const r = await call(`https://shots.ar${path}`, assets);
      expect(r.status).toBe(200);
      expect(await r.text()).toBe(file);
      expect(r.headers.get("X-Robots-Tag")).toBeNull();
      const { body } = await robots("https://shots.ar/robots.txt");
      for (const agent of ["Googlebot", "Googlebot-Image"])
        expect(allowed(body, path, agent), agent).toBe(true);
    },
  );
});

describe("T7.14 meta tags", () => {
  const args = (lang: "es" | "en", loaderData: unknown) =>
    ({
      loaderData,
      matches: [{ loaderData: { lang, messages: publicMessages(lang) } }],
    }) as never;
  const platform = { base: "shots.ar", studios: [] };

  it.each([
    ["es", "Galerías de fotos entregadas por fotógrafos."],
    ["en", "Photo galleries delivered by photographers."],
  ] as const)(
    "homepage (%s): title, description, canonical, indexable",
    (lang, text) => {
      expect(homeMeta(args(lang, { platform }))).toEqual([
        { title: "shots.ar" },
        { name: "description", content: text },
        { tagName: "link", rel: "canonical", href: "https://shots.ar/" },
      ]);
    },
  );
  it("privacy page on the apex", () => {
    const tags = privacyMeta(
      args("en", { platform: "shots.ar", contactEmail: null }),
    );
    expect(tags).toEqual([
      { title: "Privacidad / Privacy · shots.ar" },
      {
        name: "description",
        content: expect.stringMatching(/^shots\.ar is a platform/),
      },
      { tagName: "link", rel: "canonical", href: "https://shots.ar/privacy" },
    ]);
  });
  it("a studio homepage carries the meta too; other hosts do not", () => {
    const studio = (noindex: boolean) =>
      homeMeta({
        loaderData: {
          studioName: "Ana",
          origin: "https://ana.shots.ar",
          items: [],
          noindex,
        },
      } as never);
    const tag = { name: "robots", content: "noindex,nofollow" };
    expect(studio(true)).toContainEqual(tag);
    expect(studio(false)).not.toContainEqual(tag);
  });
  it("a studio's privacy page keeps its title alone", () => {
    expect(privacyMeta(args("es", { contactEmail: null }))).toEqual([
      { title: "Privacidad / Privacy" },
    ]);
  });
});
