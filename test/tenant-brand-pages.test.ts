import { env } from "cloudflare:workers";
import { renderToStaticMarkup } from "react-dom/server";
import { RouterContextProvider } from "react-router";
import { createElement } from "react";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getDb, schema } from "../app/db";
import { TENANT_1_ID } from "../app/lib/constants";
import { galleryRouteMeta } from "../app/lib/gallery-route-meta";
import { galleryLoader } from "../app/lib/server/gallery-route";
import {
  executionContext,
  nonceContext,
  tenantContext,
} from "../app/lib/server/context";
import { rootData } from "../app/lib/server/root-data";
import { homeMeta } from "../app/lib/og";
import { putTenantSetting, SETTINGS_KEYS } from "../app/lib/server/settings";
import { loader as homeLoader } from "../app/routes/home";
import { migrateDb, resetTables } from "./support/d1";

/**
 * T7.7 isolation: tenant B's pages never carry tenant #1's name, host or
 * domain; B with no settings shows what its own row says (or the neutral
 * default); B's custom name is escaped wherever it is rendered.
 */
const T2 = "00000000-0000-4000-8000-000000000002";
const B = {
  id: T2,
  subdomain: "dos",
  name: "Dos Fotos",
  timezone: "America/Montevideo",
  customHost: null,
  maxGalleries: null,
  locale: "es",
} as const;
const e = { ...env, TENANT_BASE_DOMAIN: "shots.ar" } as Env;
const NASTY = `Dos "</script><img src=x onerror=alert(1)> & 'q'`;
const ctx = (tenant: object) => {
  const c = new RouterContextProvider();
  c.set(tenantContext, tenant as never);
  c.set(nonceContext, "n");
  c.set(executionContext, {
    waitUntil() {},
    passThroughException() {},
  } as never);
  return c;
};
const FIND = (m: Record<string, string>[], k: string, v = "property") =>
  m.find((x) => x[v] === k)?.content;

beforeAll(migrateDb);
beforeEach(async () => {
  await resetTables("photos", "galleries", "settings");
  await env.DB.prepare(
    "INSERT OR IGNORE INTO tenants (id, subdomain, name, timezone, locale) VALUES (?1, 'dos', 'Dos Fotos', 'America/Montevideo', 'es')",
  )
    .bind(T2)
    .run();
  await getDb(env).insert(schema.galleries).values({
    tenantId: T2,
    id: "gb",
    driveFolderId: "fb",
    slug: "boda-b",
    title: "Boda B",
    status: "published",
  });
});

describe("T7.7 tenant B's pages", () => {
  it("home: B's name and its own origin, no trace of tenant #1", async () => {
    const d = (await homeLoader({
      request: new Request("https://dos.shots.ar/"),
      context: ctx(B),
      params: {},
    } as never)) as { studioName: string; origin: string };
    expect(d.studioName).toBe("Dos Fotos");
    expect(d.origin).toBe("https://dos.shots.ar");
    expect(JSON.stringify(d)).not.toMatch(/381/);
    const tags = homeMeta(null, d) as Record<string, string>[];
    expect(JSON.stringify(tags)).not.toMatch(/381/);
    expect(FIND(tags, "og:url")).toBe("https://dos.shots.ar/");
  });

  it("root data of B never carries tenant #1's origin even when PUBLIC_ORIGIN is set", async () => {
    const res = await rootData(
      new Request("https://dos.shots.ar/x"),
      e,
      B as never,
      "n",
    );
    const json = JSON.stringify((res as unknown as { data: unknown }).data);
    expect(json).not.toMatch(/381/);
    expect(json).toContain("https://dos.shots.ar");
  });

  it("B's custom name is escaped in every tag it reaches", async () => {
    await putTenantSetting(e, T2, SETTINGS_KEYS.studioName, NASTY.slice(0, 60));
    const res = await rootData(
      new Request("https://dos.shots.ar/x"),
      e,
      B as never,
      "n",
    );
    const root = (res as unknown as { data: { studioName: string } }).data;
    const tags = galleryRouteMeta({
      loaderData: {
        state: "unavailable",
        origin: "https://dos.shots.ar",
      } as never,
      matches: [{ id: "root", loaderData: root }],
    }) as Record<string, string>[];
    const html = renderToStaticMarkup(
      createElement(
        "head",
        null,
        tags.map((t, i) => createElement("meta", { key: i, ...t })),
      ),
    );
    expect(html).not.toContain("</script>");
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;/script&gt;");
    expect(html).not.toMatch(/381/);
  });

  it("the gallery route data carries B's origin, never PUBLIC_ORIGIN", async () => {
    const out = await galleryLoader(
      {
        request: new Request("https://dos.shots.ar/boda-b"),
        context: ctx(B),
      } as never,
      { album: "boda-b" },
      e,
    );
    const body = JSON.stringify((out as unknown as { data: unknown }).data);
    expect(body).toContain("https://dos.shots.ar");
    expect(body).not.toMatch(/381studios/);
  });

  it("B without a tenants.name row value shows the neutral default, never tenant #1's", async () => {
    const res = await rootData(
      new Request("https://dos.shots.ar/x"),
      e,
      { id: T2, subdomain: "dos" } as never,
      "n",
    );
    expect(
      (res as unknown as { data: { studioName: string } }).data.studioName,
    ).toBe("Galleries");
  });

  it("tenant #1 is untouched by B's settings", async () => {
    await putTenantSetting(e, T2, SETTINGS_KEYS.studioName, "Solo B");
    const res = await rootData(
      new Request("https://gallery.381studios.ar/"),
      e,
      { id: TENANT_1_ID },
      "n",
    );
    expect(
      (res as unknown as { data: { studioName: string } }).data.studioName,
    ).toBe("381 Studios");
  });
});
