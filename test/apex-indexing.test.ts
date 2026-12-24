import { env as testEnv } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import worker from "../workers/app";
import { publicMessages } from "../app/i18n/dictionaries";
import { meterD1 } from "../app/lib/server/d1-meter";
import { meta as homeMeta } from "../app/routes/home";
import { meta as privacyMeta } from "../app/routes/privacy";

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

/** Today's static public/robots.txt, byte for byte. */
const CLOSED = "User-agent: *\nDisallow: /\n";
const robots = async (url: string, e: Env = multi) => {
  const r = await call(url, e);
  return { r, body: await r.text() };
};

/** Google's matching: longest rule wins, Allow wins a tie, `$` anchors the end. */
function allowed(txt: string, pathAndQuery: string): boolean {
  let best = { length: -1, allow: true };
  for (const line of txt.split("\n")) {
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
    "https://pato.shots.ar/robots.txt",
    "https://app.shots.ar/robots.txt",
    "https://www.shots.ar/robots.txt",
    "https://nobody.shots.ar/robots.txt",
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
    ["an apex that is a legacy host", { ...multi, LEGACY_HOSTS: "shots.ar" }],
  ])("fails closed with %s", async (_, e) => {
    expect((await robots("https://shots.ar/robots.txt", e as Env)).body).toBe(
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
      expect(allowed(body, path), path).toBe(true);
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
      expect(allowed(body, path), path).toBe(false);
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
  it.each(["404", "500"])("a %s answer is noindex", async (status) => {
    for (const path of ["/", "/privacy"])
      expect(await tag(path, { headers: { "x-test-status": status } })).toBe(
        "noindex",
      );
  });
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
  it("a studio's privacy page keeps its title alone", () => {
    expect(privacyMeta(args("es", { contactEmail: null }))).toEqual([
      { title: "Privacidad / Privacy" },
    ]);
  });
});
