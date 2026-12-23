import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { matchRoutes, type RouteObject } from "react-router";
import type { RouteConfigEntry } from "@react-router/dev/routes";
import routes from "../../app/routes";
import { TENANT_1_ID } from "../../app/lib/constants";
import { getDb, schema } from "../../app/db";
import { legacyGalleryRedirect } from "../../app/lib/server/admin-legacy";
import { galleryPost } from "../../app/lib/server/admin-post";
import { editData } from "../../app/routes/admin.g.$id";
import { migrateDb } from "../support/d1";

const e = { ...env, DRIVE_MODE: "mock", ALLOW_DEV_ADMIN: "1" } as Env;
const ID = "00000000-0000-4000-9000-00000000a001";

beforeAll(async () => {
  await migrateDb();
  await getDb(env).insert(schema.galleries).values({
    tenantId: TENANT_1_ID,
    id: ID,
    driveFolderId: "f-adv-slugs",
    slug: "adv-boda",
    title: "Boda",
    status: "draft",
  });
});

const toObjects = (entries: RouteConfigEntry[]): RouteObject[] =>
  entries.map((r) => ({
    id: r.file,
    path: r.path,
    index: r.index,
    children: r.children ? toObjects(r.children) : undefined,
  })) as RouteObject[];

describe("old id addresses with a trailing slash", () => {
  it.each(["activity/", "favorites/", "card/", "preview/"])(
    "/admin/g/:id/%s still reaches its page (it did before this change)",
    async (rest) => {
      const m = matchRoutes(toObjects(routes), `/admin/g/${ID}/${rest}`)!;
      const splat = m.at(-1)!.params["*"]!;
      const res = await legacyGalleryRedirect(
        new Request(`http://localhost/admin/g/${ID}/${rest}`),
        e,
        TENANT_1_ID,
        ID,
        splat,
      ).catch((r: Response) => r);
      expect((res as Response).status).toBe(302);
    },
  );
});

describe("save message cookie", () => {
  it("is shown once, not again on the next tab within the 10 s", async () => {
    const thrown = (await galleryPost(
      new Request("http://localhost/admin/galleries/adv-boda", {
        method: "POST",
        body: new URLSearchParams({
          intent: "details",
          rowId: ID,
          slug: "adv-boda-2",
          title: "Boda",
          eventDate: "",
          expiresDate: "",
          expiresTime: "",
        }),
      }),
      e,
      TENANT_1_ID,
      "adv-boda",
    ).catch((r: Response) => r)) as Response;
    // A browser's jar: apply whatever the server sets.
    let jar = thrown.headers.get("Set-Cookie")!.split(";")[0]!;
    const visit = async (path: string) => {
      const data = (await editData(
        new Request(`http://localhost${path}`, { headers: { Cookie: jar } }),
        e,
        { slug: "adv-boda-2" },
        TENANT_1_ID,
      )) as Awaited<ReturnType<typeof editData>> & { init?: ResponseInit };
      const set = new Headers(data.init?.headers).get("Set-Cookie");
      if (set && /Max-Age=0/.test(set)) jar = "";
      return data.flash;
    };
    expect(await visit("/admin/galleries/adv-boda-2")).toBeDefined();
    expect(
      await visit("/admin/galleries/adv-boda-2?tab=fotos"),
    ).toBeUndefined();
  });
});
