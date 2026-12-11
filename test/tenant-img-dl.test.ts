import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getDb, schema } from "../app/db";
import { TENANT_1_ID } from "../app/lib/constants";
import { signToken } from "../app/lib/server/crypto";
import { accessFingerprint } from "../app/lib/server/access";
import { serveDownload } from "../app/lib/server/download-serve";
import { warmGalleryOnOpen } from "../app/lib/server/gallery-warm";
import { serveImage } from "../app/lib/server/images";
import type { DriveClient } from "../app/lib/server/drive-types";
import { RouterContextProvider } from "react-router";
import { executionContext, tenantContext } from "../app/lib/server/context";
import { loader as imgLoader } from "../app/routes/img.$photoId.$variant";
import { loader as dlLoader } from "../app/routes/dl.$token";
import { loader as logoLoader } from "../app/routes/brand.logo.$variant";
import { loader as manifestLoader } from "../app/routes/manifest";
import { setupAction } from "../app/routes/admin.setup";
import { PNG, multipart } from "./logo-fixtures";
import { clearCache } from "./support/cache";
import { migrateDb, resetTables } from "./support/d1";

/**
 * T7.2d adversary round: /img, /admin/img and /dl answer for the request's
 * tenant only. A photo (or token) of another tenant is the same uniform
 * answer as a missing one, BEFORE any Drive call.
 */
const T1 = TENANT_1_ID;
const T2 = "00000000-0000-4000-8000-000000000002";
const G2 = "bbbbbbbb-0000-0000-0000-00000000000b";
const P2 = "pppppppp-0000-0000-0000-000000000002";
const googleEnv = { ...env, DRIVE_MODE: "google" } as Env;
const db = getDb(env);
const JPEG = new Uint8Array([0xff, 0xd8, 1, 2, 3, 4, 5, 0xff, 0xd9]);

function fakeDrive() {
  const calls: string[] = [];
  const drive = {
    async streamFile(id: string) {
      calls.push(id);
      return new Response(JPEG.slice(), {
        status: 200,
        headers: { "Content-Length": String(JPEG.length) },
      });
    },
  } as unknown as DriveClient;
  return { drive, calls };
}
const ctx = () =>
  ({ waitUntil: () => {}, passThroughOnException() {} }) as never;

beforeAll(async () => {
  await migrateDb();
  await env.DB.prepare(
    "INSERT OR IGNORE INTO tenants (id, subdomain, name, timezone, locale) VALUES (?1, 'dos', 'Dos', 'UTC', 'es')",
  )
    .bind(T2)
    .run();
});
beforeEach(async () => {
  await resetTables("downloads", "rate_limits", "photos", "galleries");
  await clearCache();
  await db.insert(schema.galleries).values({
    id: G2,
    tenantId: T2,
    driveFolderId: "f-b",
    slug: "beta",
    title: "Beta",
    status: "published",
    requireEmail: false,
  });
  await db.insert(schema.photos).values({
    id: P2,
    tenantId: T2,
    galleryId: G2,
    baseName: "b1",
    driveHighresId: "hr-b1",
    driveWebId: "web-b1",
    driveThumbId: "th-b1",
    highresBytes: 1000,
    width: 3000,
    height: 2000,
    sort: 1,
    variantVersions: JSON.stringify({
      highres: "2026-01-01T00:00:01Z",
      web: "2026-01-01T00:00:02Z",
      ig: null,
      thumb: "2026-01-01T00:00:03Z",
      wm: null,
    }),
  });
});

const imgReq = () => new Request(`https://x.test/img/${P2}/thumb`);
const serve = (tenantId: string, drive: DriveClient) =>
  serveImage(imgReq(), { photoId: P2, variant: "thumb" }, googleEnv, ctx(), {
    drive,
    tenantId,
  });

describe("T7.2d /img and /admin/img are per tenant", () => {
  it("a photo of tenant B on tenant A's host is a plain 404 and never reaches Drive", async () => {
    const { drive, calls } = fakeDrive();
    const res = await serve(T1, drive);
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("Not found");
    expect(calls).toEqual([]);
  });

  it("the same request on B's own host is served from B's Drive", async () => {
    const { drive, calls } = fakeDrive();
    expect((await serve(T2, drive)).status).toBe(200);
    expect(calls).toEqual(["th-b1"]);
  });

  it("the admin preview is per tenant too", async () => {
    const { drive, calls } = fakeDrive();
    const res = await serveImage(
      imgReq(),
      { photoId: P2, variant: "thumb" },
      googleEnv,
      ctx(),
      { drive, tenantId: T1 },
      { admin: true },
    );
    expect(res.status).toBe(404);
    expect(calls).toEqual([]);
  });
});

describe("T7.2d /dl is per tenant", () => {
  const token = async () =>
    signToken(
      {
        t: "dl",
        jti: "j-b",
        g: G2,
        p: P2,
        v: "highres",
        vid: "x",
        pf: await accessFingerprint(env, T2, { pinHash: null } as never),
        tn: T2,
      },
      env.DOWNLOAD_SECRET,
      600,
    );
  const dl = async (tenantId: string, drive: DriveClient) =>
    serveDownload(
      new Request("https://x.test/dl/t", {
        headers: { "CF-Connecting-IP": "9.9.9.9" },
      }),
      await token(),
      googleEnv,
      { drive, tenantId },
    );

  it("B's token used on A's host is gone, without a Drive call", async () => {
    const { drive, calls } = fakeDrive();
    expect((await dl(T1, drive)).status).toBe(410);
    expect(calls).toEqual([]);
  });

  it("the same token on B's host downloads from B's Drive", async () => {
    const { drive, calls } = fakeDrive();
    expect((await dl(T2, drive)).status).toBe(200);
    expect(calls).toEqual(["hr-b1"]);
  });
});

/** The route wiring: each loader passes the Host's tenant (mock Drive mode). */
describe("T7.2d routes pass the request's tenant", () => {
  const context = (tenant: string) => {
    const c = new RouterContextProvider();
    c.set(tenantContext, { id: tenant } as never);
    c.set(executionContext, ctx());
    return c;
  };

  it("/img answers for the tenant of the Host only", async () => {
    const args = (t: string) =>
      ({
        request: imgReq(),
        params: { photoId: P2, variant: "thumb" },
        context: context(t),
      }) as never;
    expect((await imgLoader(args(T1))).status).toBe(404);
    expect((await imgLoader(args(T2))).status).toBe(302);
  });

  it("/dl answers for the tenant of the Host only", async () => {
    const token = await signToken(
      {
        t: "dl",
        jti: "j-route",
        g: G2,
        p: P2,
        v: "highres",
        vid: "x",
        pf: await accessFingerprint(env, T2, { pinHash: null } as never),
        tn: T2,
      },
      env.DOWNLOAD_SECRET,
      600,
    );
    const args = (t: string) =>
      ({
        request: new Request("https://x.test/dl/t", {
          headers: { "CF-Connecting-IP": "9.9.9.9" },
        }),
        params: { token },
        context: context(t),
      }) as never;
    expect((await dlLoader(args(T1))).status).toBe(410);
    expect((await dlLoader(args(T2))).status).toBe(302);
  });

  it("/brand/logo and the manifest read the Host's tenant", async () => {
    const e = { ...env, DRIVE_MODE: "mock", ALLOW_DEV_ADMIN: "1" } as Env;
    await setupAction(
      multipart({
        intent: "logo",
        variant: "on-light",
        file: { name: "logo.png", type: "image/png", data: PNG },
      }),
      e,
      T2,
    );
    await setupAction(
      new Request("http://localhost/admin/setup", {
        method: "POST",
        headers: {
          Origin: "http://localhost",
          "Sec-Fetch-Site": "same-origin",
        },
        body: new URLSearchParams({ intent: "studio", studioName: "Beta Co" }),
      }),
      e,
      T2,
    );
    const logo = (t: string) =>
      logoLoader({
        request: new Request("http://localhost/brand/logo/on-light"),
        params: { variant: "on-light" },
        context: context(t),
      } as never);
    expect((await logo(T1)).status).toBe(404);
    expect((await logo(T2)).status).toBe(200);
    const name = async (t: string) =>
      (
        (await (
          (await manifestLoader({
            request: new Request("http://localhost/manifest.webmanifest"),
            context: context(t),
          } as never)) as Response
        ).json()) as { name: string }
      ).name;
    expect(await name(T2)).toBe("Beta Co");
    expect(await name(T1)).not.toBe("Beta Co");
  });
});

describe("T7.2d warm-on-open looks the slug up inside the tenant", () => {
  it("B's host never warms the gallery A owns under the same slug", async () => {
    const { drive: base, calls } = fakeDrive();
    const drive = { ...base, subrequests: () => 0 } as unknown as DriveClient;
    // "beta" belongs to tenant B (seeded above): as A it is unavailable.
    const asA = await warmGalleryOnOpen(googleEnv, T1, drive, "beta");
    expect(asA.skipped).toBe("unavailable");
    expect(calls).toEqual([]);
    const asB = await warmGalleryOnOpen(googleEnv, T2, drive, "beta");
    expect(asB.skipped).not.toBe("unavailable");
  });
});
