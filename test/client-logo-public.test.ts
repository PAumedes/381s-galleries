import { TENANT_1_ID } from "../app/lib/constants";
import { env } from "cloudflare:workers";
import { RouterContextProvider } from "react-router";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getDb, schema } from "../app/db";
import { clientLogoPath } from "../app/lib/client-logo-url";
import { saveClientLogo } from "../app/lib/server/client-logo";
import { executionContext, tenantContext } from "../app/lib/server/context";
import { hashPin } from "../app/lib/server/crypto";
import {
  CLIENT_PAGE_D1_QUERIES,
  SLUG_LOADER_D1_QUERIES,
} from "../app/lib/server/d1-limits";
import { galleryLoader } from "../app/lib/server/gallery-route";
import { loadHome } from "../app/lib/server/home";
import { clearCache } from "./support/cache";
import { migrateDb, resetTables } from "./support/d1";
import { countingEnv } from "./support/warm";
import { PNG } from "./logo-fixtures";

const db = getDb(env);
const e = env as Env;
const ORIGIN = "https://gallery.381studios.ar";

type Data = Record<string, unknown> & {
  state?: string;
  clientLogo?: { v: string; name: string };
};
async function load(
  path: string,
  target: { client?: string; album: string },
  base: Env = e,
) {
  const ctx = new RouterContextProvider();
  ctx.set(tenantContext, { id: TENANT_1_ID } as never);
  ctx.set(executionContext, {
    waitUntil() {},
    passThroughException() {},
  } as never);
  const r = (await galleryLoader(
    {
      request: new Request(ORIGIN + path, {
        headers: { "Sec-Fetch-Mode": "navigate" },
      }),
      context: ctx,
    } as never,
    target,
    base,
  )) as { data?: Data; init?: ResponseInit; status?: number };
  return { data: (r.data ?? {}) as Data, raw: r };
}
const viaClient = (client: string, album: string) =>
  load(`/${client}/${album}`, { client, album });
const clientPage = (client: string, base: Env = e) =>
  load(`/${client}`, { album: client }, base);

const v = async (clientId: string) =>
  (await env.DB.prepare("SELECT logo_v FROM clients WHERE id = ?1")
    .bind(clientId)
    .first<{ logo_v: string }>())!.logo_v;

async function album(
  slug: string,
  clientId: string | null,
  over: Partial<typeof schema.galleries.$inferInsert> = {},
) {
  const id = `g-${slug}`;
  await db.insert(schema.galleries).values({
    tenantId: TENANT_1_ID,
    id,
    driveFolderId: `drive-SECRET-${slug}`,
    slug,
    title: `Title ${slug}`,
    status: "published",
    clientId,
    ...over,
  });
  await db.insert(schema.photos).values({
    tenantId: TENANT_1_ID,
    id: `p-${slug}`,
    galleryId: id,
    baseName: `IMG_${slug}`,
    driveHighresId: `hr-SECRET-${slug}`,
    sort: 0,
    width: 3000,
    height: 2000,
  });
}

beforeAll(migrateDb);
beforeEach(async () => {
  await resetTables("photos", "galleries", "clients");
  await clearCache();
  await db.insert(schema.clients).values([
    { tenantId: TENANT_1_ID, id: "c-acme", slug: "acme", name: "ACME Corp" },
    { tenantId: TENANT_1_ID, id: "c-beta", slug: "beta", name: "Beta" },
  ]);
});

describe("T6.61 client logo on the client page /:client", () => {
  it("carries the version and the client name (alt text) when the client has a logo", async () => {
    await album("a1", "c-acme");
    await saveClientLogo(e, TENANT_1_ID, "c-acme", PNG);
    const r = await clientPage("acme");
    expect(r.data.state).toBe("client");
    expect(r.data.clientLogo).toEqual({
      v: await v("c-acme"),
      name: "ACME Corp",
    });
  });

  it("has no clientLogo key without a logo, and removing the logo restores the exact payload", async () => {
    await album("a1", "c-acme");
    const before = await clientPage("acme");
    expect("clientLogo" in before.data).toBe(false);
    await saveClientLogo(e, TENANT_1_ID, "c-acme", PNG);
    await env.DB.prepare(
      "UPDATE clients SET logo_type = NULL, logo_v = NULL WHERE id = 'c-acme'",
    ).run();
    const after = await clientPage("acme");
    expect(JSON.stringify(after.data)).toBe(JSON.stringify(before.data));
  });

  it("another client's page never carries this client's logo", async () => {
    await album("a1", "c-acme");
    await album("b1", "c-beta");
    await saveClientLogo(e, TENANT_1_ID, "c-acme", PNG);
    expect("clientLogo" in (await clientPage("beta")).data).toBe(false);
  });

  it("a client PIN hides the logo (the page is public; the PIN guards the albums)", async () => {
    await album("a1", "c-acme");
    await saveClientLogo(e, TENANT_1_ID, "c-acme", PNG);
    await env.DB.prepare("UPDATE clients SET pin_hash = ?1 WHERE id = 'c-acme'")
      .bind(await hashPin("123456"))
      .run();
    const r = await clientPage("acme");
    expect(r.data.state).toBe("client");
    expect("clientLogo" in r.data).toBe(false);
    expect(JSON.stringify(r.data)).not.toContain("client-logo");
  });

  it("costs no extra D1 query", async () => {
    await album("a1", "c-acme");
    await saveClientLogo(e, TENANT_1_ID, "c-acme", PNG);
    const c = countingEnv(e);
    const r = await clientPage("acme", c.e);
    expect(r.data.clientLogo).toBeTruthy();
    expect(c.count()).toBe(CLIENT_PAGE_D1_QUERIES);
  });

  it("the studio home is untouched: no logo key anywhere, same payload with and without client logos", async () => {
    await album("a1", "c-acme", { showOnHome: true });
    const before = JSON.stringify(await loadHome(e, TENANT_1_ID));
    await saveClientLogo(e, TENANT_1_ID, "c-acme", PNG);
    const after = JSON.stringify(await loadHome(e, TENANT_1_ID));
    expect(after).toBe(before);
    expect(after).not.toContain("logo");
  });
});

describe("T6.61 client logo on the album page", () => {
  it("the open album of a client with a logo carries it, by its canonical client URL", async () => {
    await album("boda", "c-acme");
    await saveClientLogo(e, TENANT_1_ID, "c-acme", PNG);
    const r = await viaClient("acme", "boda");
    expect(r.data.state).toBe("open");
    expect(r.data.clientSlug).toBe("acme");
    expect(r.data.clientLogo).toEqual({
      v: await v("c-acme"),
      name: "ACME Corp",
    });
    expect(clientLogoPath("acme", r.data.clientLogo!.v)).toMatch(
      /^\/brand\/client-logo\/acme\?v=[0-9a-f]{16}$/,
    );
  });

  it("an album with a client without a logo, an unassigned album and another client's album have no clientLogo key", async () => {
    await album("boda", "c-acme");
    await album("solo", null);
    await album("bb", "c-beta");
    await saveClientLogo(e, TENANT_1_ID, "c-acme", PNG);
    expect("clientLogo" in (await load("/solo", { album: "solo" })).data).toBe(
      false,
    );
    expect("clientLogo" in (await viaClient("beta", "bb")).data).toBe(false);
  });

  it("payload identity: a logo-less album of a client has the same keys as one of another logo-less client", async () => {
    await album("boda", "c-acme");
    await album("bb", "c-beta");
    const a = await viaClient("acme", "boda");
    const b = await viaClient("beta", "bb");
    expect(Object.keys(a.data).sort()).toEqual(Object.keys(b.data).sort());
    expect("clientLogo" in a.data).toBe(false);
  });

  it("a PIN-locked album (own PIN) shows no logo before the PIN, and no logo URL in the payload", async () => {
    await album("priv", "c-acme", { pinHash: await hashPin("123456") });
    await saveClientLogo(e, TENANT_1_ID, "c-acme", PNG);
    const r = await viaClient("acme", "priv");
    expect(r.data.state).toBe("locked");
    expect("clientLogo" in r.data).toBe(false);
    expect(JSON.stringify(r.data)).not.toMatch(/client-logo|"v":/);
  });

  it("a client-PIN-locked album shows no logo at the gate", async () => {
    await album("boda", "c-acme");
    await saveClientLogo(e, TENANT_1_ID, "c-acme", PNG);
    await env.DB.prepare("UPDATE clients SET pin_hash = ?1 WHERE id = 'c-acme'")
      .bind(await hashPin("123456"))
      .run();
    const r = await viaClient("acme", "boda");
    expect(r.data.state).toBe("locked");
    expect("clientLogo" in r.data).toBe(false);
  });

  it("an unavailable (draft) album leaks nothing about the client or its logo", async () => {
    await album("dra", "c-acme", { status: "draft" });
    await saveClientLogo(e, TENANT_1_ID, "c-acme", PNG);
    const r = await viaClient("acme", "dra");
    expect(r.data.state).toBe("unavailable");
    expect(JSON.stringify(r.data)).not.toMatch(/client-logo|ACME|acme/);
  });

  it("costs no extra D1 query, with or without a logo", async () => {
    await album("boda", "c-acme");
    const without = countingEnv(e);
    await load("/acme/boda", { client: "acme", album: "boda" }, without.e);
    await saveClientLogo(e, TENANT_1_ID, "c-acme", PNG);
    const withLogo = countingEnv(e);
    const r = await load(
      "/acme/boda",
      { client: "acme", album: "boda" },
      withLogo.e,
    );
    expect(r.data.clientLogo).toBeTruthy();
    expect(withLogo.count()).toBe(without.count());
    expect(withLogo.count()).toBeLessThanOrEqual(SLUG_LOADER_D1_QUERIES);
  });

  it("never exposes Drive ids, R2 keys or the client id with the logo", async () => {
    await album("boda", "c-acme");
    await saveClientLogo(e, TENANT_1_ID, "c-acme", PNG);
    const s = JSON.stringify((await viaClient("acme", "boda")).data);
    expect(s).not.toMatch(/drive-SECRET|hr-SECRET|brand\/client-logo|c-acme/);
  });
});
