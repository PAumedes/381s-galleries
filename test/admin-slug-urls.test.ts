import { TENANT_1_ID } from "../app/lib/constants";
import { migrateDb } from "./support/d1";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { matchRoutes, type RouteObject } from "react-router";
import type { RouteConfigEntry } from "@react-router/dev/routes";
import routes from "../app/routes";
import { getDb, schema } from "../app/db";
import {
  clientEditData,
  createClientAction,
} from "../app/lib/server/admin-clients";
import { clientPost, galleryPost } from "../app/lib/server/admin-post";
import { legacyGalleryRedirect } from "../app/lib/server/admin-legacy";
import { withInit } from "../app/lib/server/admin-flash";
import { editData } from "../app/routes/admin.g.$id";
import { activityData } from "../app/routes/admin.g.$id.activity";
import { csvResponse } from "../app/routes/admin.g.$id.activity-csv";
import { cardData } from "../app/routes/admin.g.$id.card";
import { favoritesData } from "../app/routes/admin.g.$id.favorites";
import { txtResponse } from "../app/routes/admin.g.$id.favorites-txt";
import { previewData } from "../app/routes/admin.g.$id.preview";

const e = { ...env, DRIVE_MODE: "mock", ALLOW_DEV_ADMIN: "1" } as Env;
const anon = { ...e, ALLOW_DEV_ADMIN: "0" } as Env;
const db = getDb(env);
const T1 = TENANT_1_ID;
const T2 = "00000000-0000-4000-8000-0000000000c2";
const UUIDISH = "aaaaaaaa-1111-4222-8333-444444444444";

beforeAll(async () => {
  await migrateDb();
  await env.DB.prepare(
    "INSERT OR IGNORE INTO tenants (id, subdomain, name, timezone, locale) VALUES (?, 'slugtwo', 'Two', 'UTC', 'es')",
  )
    .bind(T2)
    .run();
});
beforeEach(async () => {
  await db.delete(schema.galleries);
  await db.delete(schema.clients);
});

let n = 0;
const uid = () => `00000000-0000-4000-9000-${String(++n).padStart(12, "0")}`;

async function gallery(
  tenantId: string,
  slug: string,
  over: Partial<typeof schema.galleries.$inferInsert> = {},
) {
  const id = over.id ?? uid();
  await db.insert(schema.galleries).values({
    tenantId,
    id,
    driveFolderId: `f-${id}`,
    slug,
    title: `${slug}@${tenantId === T1 ? "one" : "two"}`,
    status: "draft",
    ...over,
  });
  return id;
}
async function client(tenantId: string, slug: string, id = uid()) {
  await db.insert(schema.clients).values({
    tenantId,
    id,
    slug,
    name: `${slug}@${tenantId === T1 ? "one" : "two"}`,
  });
  return id;
}
const row = async (id: string) =>
  (
    await db.select().from(schema.galleries).where(eq(schema.galleries.id, id))
  )[0];
const clientRow = async (id: string) =>
  (await db.select().from(schema.clients).where(eq(schema.clients.id, id)))[0];

const get = (path: string) => new Request(`http://localhost${path}`);
const post = (path: string, fields: Record<string, string>) =>
  new Request(`http://localhost${path}`, {
    method: "POST",
    body: new URLSearchParams(fields),
  });
/** The response a loader/action threw or returned. */
async function response(p: Promise<unknown>): Promise<Response> {
  try {
    const v = await p;
    if (v instanceof Response) return v;
  } catch (err) {
    if (err instanceof Response) return err;
    throw err;
  }
  throw new Error("no response");
}

function toObjects(entries: RouteConfigEntry[]): RouteObject[] {
  return entries.map((r) => ({
    id: r.file,
    path: r.path,
    index: r.index,
    children: r.children ? toObjects(r.children) : undefined,
  })) as RouteObject[];
}
const matched = (p: string) =>
  matchRoutes(toObjects(routes), p)?.map((m) => m.route.id) ?? [];

describe("admin slug URLs: routes", () => {
  it.each([
    ["/admin/galleries/boda", "routes/admin.g.$id.tsx"],
    ["/admin/galleries/boda/activity", "routes/admin.g.$id.activity.tsx"],
    ["/admin/galleries/boda/favorites", "routes/admin.g.$id.favorites.tsx"],
    ["/admin/clients/not-models", "routes/admin.clients.$id.tsx"],
  ])("%s is inside the admin shell", (path, file) => {
    expect(matched(path)).toEqual(["routes/admin.tsx", file]);
  });
  it.each([
    [
      "/admin/galleries/boda/activity.csv",
      "routes/admin.g.$id.activity-csv.tsx",
    ],
    [
      "/admin/galleries/boda/favorites.txt",
      "routes/admin.g.$id.favorites-txt.tsx",
    ],
    ["/admin/galleries/boda/card", "routes/admin.g.$id.card.tsx"],
    ["/admin/galleries/boda/preview", "routes/admin.g.$id.preview.tsx"],
  ])("%s is outside the shell", (path, file) => {
    expect(matched(path)).toEqual([file]);
  });
  it.each(["g", "galleries", "clients", "setup", "ayuda", "card", "preview"])(
    "a gallery slugged %s is still the gallery, not an admin page",
    (slug) => {
      expect(matched(`/admin/galleries/${slug}`)).toEqual([
        "routes/admin.tsx",
        "routes/admin.g.$id.tsx",
      ]);
    },
  );
  it.each([
    "",
    "/activity",
    "/favorites",
    "/activity.csv",
    "/favorites.txt",
    "/card",
    "/preview",
  ])("old /admin/g/:id%s goes to the redirect route", (sub) => {
    expect(matched(`/admin/g/${UUIDISH}${sub}`)).toEqual([
      "routes/admin.g.$id.legacy.tsx",
    ]);
  });
});

describe("admin slug URLs: two tenants with the same slug", () => {
  let one = "";
  let two = "";
  beforeEach(async () => {
    one = await gallery(T1, "boda");
    two = await gallery(T2, "boda");
  });
  const by = { slug: "boda" };

  it("every page resolves the slug inside its own tenant", async () => {
    for (const [tenant, id, title] of [
      [T1, one, "boda@one"],
      [T2, two, "boda@two"],
    ]) {
      const edit = await editData(get("/x"), e, by, tenant);
      expect(edit.gallery).toMatchObject({ id, title });
      const act = await activityData(get("/x"), e, by, tenant);
      expect(act.gallery).toMatchObject({ id, title });
      const fav = await favoritesData(get("/x"), e, by, tenant);
      expect(fav.gallery).toMatchObject({ id, title });
      expect(await cardData(get("/x"), e, by, tenant)).toMatchObject({ title });
      expect(await previewData(get("/x"), e, by, tenant)).toMatchObject({ id });
      expect((await csvResponse(get("/x"), e, by, tenant)).status).toBe(200);
      expect((await txtResponse(get("/x"), e, by, tenant)).status).toBe(200);
    }
  });
  it("matches the slug whatever its case", async () => {
    const edit = await editData(get("/x"), e, { slug: "BODA" }, T1);
    expect(edit.gallery.id).toBe(one);
  });
  it.each([
    ["unknown slug", () => "nope"],
    ["another tenant's only slug", () => "solo-two"],
    ["an id in the slug position", () => one],
  ])("%s is a 404 on every page", async (_n, slug) => {
    await gallery(T2, "solo-two");
    for (const load of [
      editData,
      activityData,
      favoritesData,
      cardData,
      previewData,
      csvResponse,
      txtResponse,
    ]) {
      const r = await response(load(get("/x"), e, { slug: slug() }, T1));
      expect(r.status).toBe(404);
    }
  });
  it("anonymous is a 401 even for a real slug", async () => {
    expect((await response(editData(get("/x"), anon, by, T1))).status).toBe(
      401,
    );
  });
});

describe("admin slug URLs: old /admin/g/:id addresses", () => {
  it.each([
    ["", ""],
    ["activity", "/activity"],
    ["favorites", "/favorites"],
    ["activity.csv", "/activity.csv"],
    ["favorites.txt", "/favorites.txt"],
    ["card", "/card"],
    ["preview", "/preview"],
  ])(
    "'%s' redirects (302) to the slug, keeping the query",
    async (rest, sub) => {
      const id = await gallery(T1, "boda");
      const r = await response(
        legacyGalleryRedirect(
          get(`/admin/g/${id}?tab=fotos&lang=en`),
          e,
          T1,
          id,
          rest,
        ),
      );
      expect(r.status).toBe(302);
      expect(r.headers.get("Location")).toBe(
        `/admin/galleries/boda${sub}?tab=fotos&lang=en`,
      );
      expect(r.headers.get("Cache-Control")).toContain("no-store");
    },
  );
  it("unknown id, other tenant's id, slug in the id position and unknown sub-page are 404", async () => {
    const mine = await gallery(T1, "boda");
    const theirs = await gallery(T2, "otra");
    for (const [id, rest] of [
      [uid(), ""],
      [theirs, ""],
      ["boda", ""],
      [mine, "nope"],
      [mine, "activity/x"],
    ]) {
      const r = await response(
        legacyGalleryRedirect(get("/admin/g/x"), e, T1, id!, rest!),
      );
      expect(r.status).toBe(404);
    }
  });
  it("anonymous is a 401 and learns no slug", async () => {
    const id = await gallery(T1, "boda");
    const r = await response(
      legacyGalleryRedirect(get("/x"), anon, T1, id, ""),
    );
    expect(r.status).toBe(401);
    expect(r.headers.get("Location")).toBeNull();
  });
});

describe("admin slug URLs: client page", () => {
  it("the same slug in two tenants shows each its own", async () => {
    const a = await client(T1, "not-models");
    const b = await client(T2, "not-models");
    for (const [tenant, id] of [
      [T1, a],
      [T2, b],
    ]) {
      const data = await clientEditData(get("/x"), e, tenant!, {
        slug: "not-models",
      });
      expect(data.client.id).toBe(id);
    }
  });
  it("an old /admin/clients/<id> redirects (302) to the slug, keeping the query", async () => {
    const id = await client(T1, "not-models");
    const r = await response(
      clientEditData(get(`/admin/clients/${id}?x=1`), e, T1, { slug: id }),
    );
    expect(r.status).toBe(302);
    expect(r.headers.get("Location")).toBe("/admin/clients/not-models?x=1");
    expect(r.headers.get("Cache-Control")).toContain("no-store");
  });
  it("unknown, other tenant's id and other tenant's slug are 404", async () => {
    const theirs = await client(T2, "theirs");
    for (const slug of ["nope", theirs, "theirs"]) {
      const r = await response(clientEditData(get("/x"), e, T1, { slug }));
      expect(r.status).toBe(404);
    }
  });
  it("a slug shaped like another client's id wins over that id", async () => {
    await client(T1, "older", UUIDISH);
    const b = await client(T1, UUIDISH);
    const data = await clientEditData(get("/x"), e, T1, { slug: UUIDISH });
    expect(data.client.id).toBe(b);
  });
  it("a new client opens at its slug", async () => {
    const r = await response(
      createClientAction(post("/admin/clients", { name: "Not Models" }), e, T1),
    );
    expect(r.headers.get("Location")).toBe("/admin/clients/not-models");
  });
});

const details = (rowId: string, slug: string, title = "Nuevo") => ({
  intent: "details",
  rowId,
  slug,
  title,
  eventDate: "",
  expiresDate: "",
  expiresTime: "",
});
const gPost = (
  urlSlug: string,
  fields: Record<string, string>,
  tenant = T1,
  env_ = e,
) =>
  galleryPost(
    post(`/admin/galleries/${urlSlug}?tab=fotos`, fields),
    env_,
    tenant,
    urlSlug,
  );

describe("admin slug URLs: gallery form posts", () => {
  it("applies to the posted row, not to whoever holds the URL slug now", async () => {
    // The page was loaded as "boda"; meanwhile that row was renamed and
    // another gallery took the slug.
    const mine = await gallery(T1, "renamed");
    const other = await gallery(T1, "boda");
    const r = await response(
      gPost("boda", { intent: "status", to: "publish", rowId: mine }),
    );
    expect((await row(mine))!.status).toBe("published");
    expect((await row(other))!.status).toBe("draft");
    expect(r.status).toBe(303);
    expect(r.headers.get("Location")).toBe(
      "/admin/galleries/renamed?tab=fotos",
    );
  });
  it("answers with the result when the URL is current", async () => {
    const id = await gallery(T1, "boda");
    expect(
      await gPost("boda", { intent: "status", to: "publish", rowId: id }),
    ).toMatchObject({ intent: "status", ok: true });
  });
  it("without a row id it is refused and nothing changes", async () => {
    const id = await gallery(T1, "boda");
    const r = await response(
      gPost("boda", { intent: "status", to: "publish" }),
    );
    expect(r.status).toBe(404);
    expect((await row(id))!.status).toBe("draft");
  });
  it("another tenant's row id is a 404 and nothing changes", async () => {
    await gallery(T1, "boda");
    const theirs = await gallery(T2, "boda");
    const r = await response(
      gPost("boda", { intent: "status", to: "publish", rowId: theirs }),
    );
    expect(r.status).toBe(404);
    expect((await row(theirs))!.status).toBe("draft");
  });
  it("a slug rename redirects to the new address and the message survives", async () => {
    const id = await gallery(T1, "boda");
    const r = await response(gPost("boda", details(id, "Boda-Ana")));
    expect(r.status).toBe(303);
    expect(r.headers.get("Location")).toBe(
      "/admin/galleries/boda-ana?tab=fotos",
    );
    const cookie = r.headers.get("Set-Cookie")!;
    for (const a of ["HttpOnly", "Path=/admin", "SameSite=Lax", "Max-Age="])
      expect(cookie).toContain(a);
    const next = new Request("http://localhost/admin/galleries/boda-ana", {
      headers: { Cookie: cookie.split(";")[0]! },
    });
    const data = await editData(next, e, { slug: "boda-ana" }, T1);
    expect(data.flash).toMatchObject({ intent: "details", ok: true });
    expect(data.flash!.message).toBeTruthy();
  });
  it("the flash of one gallery is not shown on another, and garbage is ignored", async () => {
    const id = await gallery(T1, "boda");
    await gallery(T1, "otra");
    const r = await response(gPost("boda", details(id, "nueva")));
    const cookie = r.headers.get("Set-Cookie")!.split(";")[0]!;
    for (const c of [cookie, "admin_flash=%E0%A4%A", "admin_flash=nope"]) {
      const data = await editData(
        new Request("http://localhost/x", { headers: { Cookie: c } }),
        e,
        { slug: "otra" },
        T1,
      );
      expect(data.flash).toBeUndefined();
    }
  });
  it("a refused rename stays on the page with the error", async () => {
    const id = await gallery(T1, "boda");
    await gallery(T1, "otra");
    expect(await gPost("boda", details(id, "otra"))).toMatchObject({
      ok: false,
      fieldErrors: { slug: expect.any(String) },
    });
  });
  it("anonymous and cross-site are refused before anything", async () => {
    const id = await gallery(T1, "boda");
    const fields = { intent: "status", to: "publish", rowId: id };
    expect((await response(gPost("boda", fields, T1, anon))).status).toBe(401);
    const cross = new Request("http://localhost/admin/galleries/boda", {
      method: "POST",
      headers: { "Sec-Fetch-Site": "cross-site" },
      body: new URLSearchParams(fields),
    });
    expect((await response(galleryPost(cross, e, T1, "boda"))).status).toBe(
      403,
    );
    expect((await row(id))!.status).toBe("draft");
  });
});

const save = (rowId: string, slug: string) => ({
  intent: "save",
  rowId,
  slug,
  name: "Nuevo",
  defaultMode: "delivery",
});
const cPost = (urlSlug: string, fields: Record<string, string>, tenant = T1) =>
  clientPost(post(`/admin/clients/${urlSlug}`, fields), e, tenant, urlSlug);

describe("admin slug URLs: client form posts", () => {
  it("applies to the posted row, not to whoever holds the URL slug now", async () => {
    const mine = await client(T1, "renamed");
    const other = await client(T1, "acme");
    const r = await response(cPost("acme", save(mine, "renamed")));
    expect((await clientRow(mine))!.name).toBe("Nuevo");
    expect((await clientRow(other))!.name).toBe("acme@one");
    expect(r.headers.get("Location")).toBe("/admin/clients/renamed");
  });
  it("a rename redirects to the new address with the message", async () => {
    const id = await client(T1, "acme");
    const r = await response(cPost("acme", save(id, "not-models")));
    expect(r.status).toBe(303);
    expect(r.headers.get("Location")).toBe("/admin/clients/not-models");
    const data = await clientEditData(
      new Request("http://localhost/admin/clients/not-models", {
        headers: { Cookie: r.headers.get("Set-Cookie")!.split(";")[0]! },
      }),
      e,
      T1,
      { slug: "not-models" },
    );
    expect(data.flash).toMatchObject({ intent: "save", ok: true });
  });
  it("answers with the result when the slug did not change", async () => {
    const id = await client(T1, "acme");
    expect(await cPost("acme", save(id, "acme"))).toMatchObject({ ok: true });
  });
  it("no row id or another tenant's: 404, nothing changes", async () => {
    await client(T1, "acme");
    const theirs = await client(T2, "acme");
    for (const fields of [{ intent: "pinRemove" }, save(theirs, "x")]) {
      expect((await response(cPost("acme", fields as never))).status).toBe(404);
    }
    expect((await clientRow(theirs))!.name).toBe("acme@two");
  });
});

describe("admin slug URLs: what a route returns to clear the flash", () => {
  it("sends the loader's headers along with the payload", () => {
    const init = { headers: { "Set-Cookie": "a=; Max-Age=0" } };
    const out = withInit({ n: 1, init }) as unknown as {
      data: unknown;
      init: unknown;
    };
    expect(out.data).toEqual({ n: 1 });
    expect(out.init).toEqual(init);
    expect(withInit({ n: 1 })).toEqual({ n: 1 });
  });
});

describe("admin slug URLs: PIN forms", () => {
  it.each([
    [
      "gallery",
      async () => {
        const id = await gallery(T1, "boda");
        return {
          set: () =>
            gPost("boda", {
              intent: "pin",
              mode: "set",
              rowId: id,
              pin: "4821 77",
            }),
          remove: () =>
            gPost("boda", { intent: "pin", mode: "remove", rowId: id }),
          shown: async () =>
            (await editData(get("/x"), e, { slug: "boda" }, T1)).gallery.pin,
        };
      },
    ],
    [
      "client",
      async () => {
        const id = await client(T1, "acme");
        return {
          set: () =>
            cPost("acme", { intent: "pinSet", rowId: id, pin: "4821 77" }),
          remove: () => cPost("acme", { intent: "pinRemove", rowId: id }),
          shown: async () =>
            (await clientEditData(get("/x"), e, T1, { slug: "acme" })).client
              .pin,
        };
      },
    ],
  ])("%s: set, shown again, removed", async (_n, setup) => {
    const page = await setup();
    expect(await page.set()).toMatchObject({ ok: true });
    expect(await page.shown()).toBe("4821 77");
    expect(await page.remove()).toMatchObject({ ok: true });
    expect(await page.shown()).toBeNull();
  });
});
