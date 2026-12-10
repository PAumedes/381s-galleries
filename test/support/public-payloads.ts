/**
 * The public surface of ONE tenant side, through the route entry points only
 * (loaders and actions with a request context), normalised so two runs compare:
 * Set-Cookie keeps its name and flags, not the signed value. Used by the golden
 * test (tenant #1 alone, recorded on the code before T7.2e) and by the isolation
 * test (tenant #1 next to a look-alike tenant B must give the same bytes).
 */
import { env } from "cloudflare:workers";
import {
  galleryAction,
  galleryLoader,
} from "../../app/lib/server/gallery-route";
import {
  gallerySessionCookie,
  pinFingerprint,
} from "../../app/lib/server/auth";
import { loader as homeLoader } from "../../app/routes/home";
import { loader as imgLoader } from "../../app/routes/img.$photoId.$variant";
import { loader as manifestLoader } from "../../app/routes/api.g.$slug.manifest";
import { action as approvalAction } from "../../app/routes/api.g.$slug.approvals";
import {
  action as favAction,
  loader as favLoader,
} from "../../app/routes/api.g.$slug.favorites";
import { action as visitorAction } from "../../app/routes/api.g.$slug.visitor";
import { previewData } from "../../app/routes/admin.g.$id.preview";
import {
  browser,
  cookieHeader,
  cookiesOf,
  ctxOf,
  S,
  type Side,
} from "./tenant-public";

const e = env as Env;

/** Strips the signed value of every cookie (it carries a timestamp). */
export const cookieShapes = (cookies: string[]) =>
  cookies.map((c) => c.replace(/^([^=]+)=[^;]*/, "$1=<token>"));

async function plain(res: unknown) {
  const r = res as {
    type?: string;
    data?: unknown;
    init?: ResponseInit & { headers?: HeadersInit };
    status?: number;
    headers?: Headers;
  } & Partial<Response>;
  if (r instanceof Response) {
    const text = await r.text();
    const h = Object.fromEntries(
      [...r.headers.entries()].filter(([k]) => k !== "set-cookie"),
    );
    return {
      status: r.status,
      headers: h,
      cookies: cookieShapes(r.headers.getSetCookie()),
      body:
        text.startsWith("{") || text.startsWith("[") ? JSON.parse(text) : text,
    };
  }
  if (r.type !== "DataWithResponseInit") return { body: res };
  const h = new Headers(r.init?.headers);
  const cookies = cookieShapes(h.getSetCookie());
  h.delete("set-cookie");
  return {
    status: r.init?.status ?? 200,
    headers: Object.fromEntries(h.entries()),
    cookies,
    body: r.data,
  };
}

/** A session cookie of the gallery for `visitorId` (the way the app mints it). */
export async function sessionFor(
  galleryId: string,
  visitorId: string,
  tenantId?: string,
) {
  return cookieHeader([
    await gallerySessionCookie(
      {
        galleryId,
        unlocked: true,
        visitorId,
        pf: await pinFingerprint(null, e),
        ...(tenantId ? { t: tenantId } : {}),
      } as never,
      e,
      { secure: true },
    ),
  ]);
}

export async function publicPayloads(side: Side, tenantId: string) {
  const i = S(side);
  const out: Record<string, unknown> = {};
  const page = async (
    key: string,
    path: string,
    album: string,
    client?: string,
  ) => {
    try {
      out[key] = await plain(
        await galleryLoader(
          { request: browser(path), context: ctxOf(tenantId) } as never,
          client ? { client, album } : { album },
          e,
        ),
      );
    } catch (err) {
      // `redirect()` returns a Response; anything thrown is part of the shape.
      out[key] = {
        threw: err instanceof Response ? await plain(err) : String(err),
      };
    }
  };
  await page("boda", "/boda", "boda");
  await page("acme/boda", "/acme/boda", "boda", "acme");
  await page("privada", "/privada", "privada");
  await page("vault/boveda", "/vault/boveda", "boveda", "vault");
  await page("acme (client page)", "/acme", "acme");
  await page("vault (client page)", "/vault", "vault");
  await page("acme/versionada", "/acme/versionada", "versionada", "acme");
  await page("solo", `/${i.soloSlug}`, i.soloSlug);
  await page("missing", "/nope", "nope");
  out.home = await plain(
    await homeLoader({
      request: browser("/"),
      context: ctxOf(tenantId),
    } as never),
  );
  out.preview = await previewData(
    new Request(ORIGIN_ADMIN, { headers: {} }),
    { ...e, DRIVE_MODE: "mock", ALLOW_DEV_ADMIN: "1" } as Env,
    i.boda,
    tenantId,
  );
  out.manifest = await plain(
    await manifestLoader({
      request: browser("/api/g/boda/manifest"),
      params: { slug: "boda" },
      context: ctxOf(tenantId),
    } as never),
  );
  out.img = await plain(
    await imgLoader({
      request: browser(`/img/${i.bodaP1}/thumb`),
      params: { photoId: i.bodaP1, variant: "thumb" },
      context: ctxOf(tenantId),
    } as never),
  );
  out.imgOther = await plain(
    await imgLoader({
      request: browser(`/img/${i.bodaP1}/nope`),
      params: { photoId: i.bodaP1, variant: "nope" },
      context: ctxOf(tenantId),
    } as never),
  );
  // PIN: wrong, then right.
  const form = (pin: string) =>
    new Request(`https://gallery.381studios.ar/privada`, {
      method: "POST",
      headers: {
        "CF-Connecting-IP": "203.0.113.9",
        "Sec-Fetch-Site": "same-origin",
      },
      body: new URLSearchParams({ pin }),
    });
  out.pinWrong = await plain(
    await galleryAction(
      { request: form("0000"), context: ctxOf(tenantId) } as never,
      { album: "privada" },
      e,
    ),
  );
  out.pinRight = await plain(
    await galleryAction(
      { request: form(i.pin), context: ctxOf(tenantId) } as never,
      { album: "privada" },
      e,
    ),
  );
  // Favorites: list as the seeded visitor, set one, list again.
  const cookie = await sessionFor(i.boda, i.visitor, tenantId);
  const favReq = (method: string, body?: unknown) =>
    browser("/api/g/boda/favorites", {
      method,
      headers: { Cookie: cookie, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const favCall = (fn: typeof favLoader | typeof favAction, req: Request) =>
    fn({
      request: req,
      params: { slug: "boda" },
      context: ctxOf(tenantId),
    } as never);
  out.favList = await plain(await favCall(favLoader, favReq("GET")));
  out.favSet = await plain(
    await favCall(favAction, favReq("POST", { photoId: i.bodaP2, on: true })),
  );
  out.favSetForeign = await plain(
    await favCall(favAction, favReq("POST", { photoId: "p-nope", on: true })),
  );
  out.favList2 = await plain(await favCall(favLoader, favReq("GET")));
  out.visitor = await plain(
    await visitorAction({
      request: browser("/api/g/boda/visitor", {
        method: "POST",
        headers: { Cookie: cookie, "Content-Type": "application/json" },
        body: JSON.stringify({ email: `new-${side}@x.test`, name: "N" }),
      }),
      params: { slug: "boda" },
      context: ctxOf(tenantId),
    } as never),
  );
  // Approvals of the versioned album.
  const vcookie = await sessionFor(i.vers, i.visitorV, tenantId);
  const verCall = (
    fn: typeof favLoader | typeof approvalAction,
    req: Request,
  ) =>
    fn({
      request: req,
      params: { slug: "versionada" },
      context: ctxOf(tenantId),
    } as never);
  const vreq = (url: string, method: string, body?: unknown) =>
    browser(url, {
      method,
      headers: { Cookie: vcookie, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  out.verList = await plain(
    await verCall(favLoader, vreq("/api/g/versionada/favorites", "GET")),
  );
  out.approvalOff = await plain(
    await verCall(
      approvalAction,
      vreq("/api/g/versionada/approvals", "POST", {
        photoId: i.versP,
        version: 2,
        on: false,
      }),
    ),
  );
  out.approvalOn = await plain(
    await verCall(
      approvalAction,
      vreq("/api/g/versionada/approvals", "POST", {
        photoId: i.versP,
        version: 2,
        on: true,
      }),
    ),
  );
  out.approvalStale = await plain(
    await verCall(
      approvalAction,
      vreq("/api/g/versionada/approvals", "POST", {
        photoId: i.versP,
        version: 1,
        on: true,
      }),
    ),
  );
  out.verList2 = await plain(
    await verCall(favLoader, vreq("/api/g/versionada/favorites", "GET")),
  );
  return out;
}

const ORIGIN_ADMIN = "http://localhost/admin/g/x/preview";
