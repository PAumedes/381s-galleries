import { data, redirect, type RouterContextProvider } from "react-router";

import { getLang, langCookie } from "../../i18n/lang";
import { executionContext, tenantContext } from "./context";
import { getTenantDrive } from "./drive-factory";
import { loadGallery, unlockGallery, type GalleryData } from "./gallery";
import { warmGalleryOnOpen } from "./gallery-warm";
import { resolveGallery, type GalleryTarget } from "./gallery-resolve";
import {
  loadClientPage,
  parsePageParam,
  type ClientPageData,
} from "./client-page";
import { tiffTileApplies } from "./cover";
import { backLink, type BackToClient } from "./back-to-client";
import type { ClientLogoRef } from "../client-logo-url";
import { PAGE_PARAM } from "../page-param";
import { pinFeedback } from "./pin-feedback";
import { NOSNIFF, PRIVATE_NO_STORE } from "./http";
import { publicOrigin } from "./public-url";

/** What `/:slug` and `/:client/:album` loaders return (the page's data). */
export type GalleryRouteData = (GalleryData | ClientPageData) & {
  origin: string;
  /** Owning client's slug; never on an unavailable page (no leak). */
  clientSlug?: string;
  /**
   * The owning client's logo (T6.61), only on an OPEN album: the PIN gate and
   * unavailable pages never carry it (nothing leaks before the PIN).
   */
  clientLogo?: ClientLogoRef;
  /** Only for a visitor who came from the owning client's page (T6.50). */
  backToClient?: BackToClient;
};

type Args = { request: Request; context: Readonly<RouterContextProvider> };
type RouteEnv = Env;

const SECURITY_HEADERS = {
  "Cache-Control": PRIVATE_NO_STORE,
  "Referrer-Policy": "same-origin",
  "X-Frame-Options": "DENY",
  ...NOSNIFF,
  "X-Robots-Tag": "noindex, nofollow",
};

function baseHeaders(request: Request): Headers {
  const h = new Headers(SECURITY_HEADERS);
  const url = new URL(request.url);
  if (url.searchParams.has("lang")) {
    h.append("Set-Cookie", langCookie(getLang(request)));
  }
  return h;
}

/**
 * Loader shared by `/:slug` and `/:client/:album`. The URL decides first
 * (`resolveGallery`: 302 to the canonical address, or render), then the page
 * loads from the row that lookup already fetched. A `/:slug` with no album hit
 * is looked up as a client homepage (T6.40e) before it becomes the 404.
 */
export async function galleryLoader(
  { request, context }: Args,
  target: GalleryTarget,
  env: RouteEnv,
) {
  const headers = baseHeaders(request);
  const tenant = context.get(tenantContext);
  const tenantId = tenant.id;
  const res = await resolveGallery(env, tenantId, target);
  if (res.kind === "redirect")
    return redirect(res.path + new URL(request.url).search, {
      status: 302,
      headers,
    });
  if (!res.hit && target.client === undefined) {
    const page = await loadClientPage(
      env,
      tenantId,
      target.album,
      parsePageParam(new URL(request.url).searchParams.getAll(PAGE_PARAM)),
    );
    if (page)
      return data(
        { ...page, origin: publicOrigin(env, tenant, request) },
        { headers },
      );
  }
  const result = await loadGallery(request, target.album, env, tenantId, {
    gallery: res.hit?.gallery,
  });
  // Fill R2 for the next photos in the background (bounded, best effort).
  if (result.data.state === "open")
    context
      .get(executionContext)
      .waitUntil(
        warmGalleryOnOpen(
          env,
          tenantId,
          getTenantDrive(env, tenantId),
          target.album,
        ).catch(() => {}),
      );
  if (result.setCookie) headers.append("Set-Cookie", result.setCookie);
  const clientSlug =
    result.data.state === "unavailable" ? null : res.hit?.clientSlug;
  const clientLogo =
    result.data.state === "open" && res.hit?.clientLogoV && res.hit.clientName
      ? { v: res.hit.clientLogoV, name: res.hit.clientName }
      : undefined;
  const back =
    result.data.state === "unavailable"
      ? {}
      : await backLink(
          request,
          res.hit,
          {
            coverId:
              result.data.state === "open"
                ? result.data.gallery.coverPhotoId
                : null,
            tiffOnly:
              result.data.state === "open" &&
              !!res.hit &&
              tiffTileApplies(res.hit.gallery) &&
              result.data.photos.length > 0 &&
              result.data.photos.every((p) => p.noPreview),
          },
          env,
          tenantId,
        );
  if (back.setCookie) headers.append("Set-Cookie", back.setCookie);
  return data(
    {
      ...result.data,
      origin: publicOrigin(env, tenant, request),
      ...(clientSlug ? { clientSlug } : {}),
      ...(clientLogo ? { clientLogo } : {}),
      ...(back.link ? { backToClient: back.link } : {}),
    },
    { status: result.status, headers },
  );
}

/** PIN POST: stays on the URL that rendered the form, 303s to the canonical one. */
export async function galleryAction(
  { request, context }: Args,
  target: GalleryTarget,
  env: RouteEnv,
) {
  const headers = baseHeaders(request);
  const tenantId = context.get(tenantContext).id;
  const result = await unlockGallery(
    request,
    target.album,
    env,
    tenantId,
    target.client,
  );
  if (result.status === 303) {
    if (result.setCookie) headers.append("Set-Cookie", result.setCookie);
    return redirect(result.location, { status: 303, headers });
  }
  return data(pinFeedback(request, result), {
    status: result.status,
    headers,
  });
}

/** The routes' `headers` export: security headers plus every Set-Cookie. */
export function galleryHeaders({
  loaderHeaders,
  actionHeaders,
}: {
  loaderHeaders: Headers;
  actionHeaders: Headers;
}) {
  const h = new Headers(SECURITY_HEADERS);
  for (const src of [loaderHeaders, actionHeaders]) {
    for (const cookie of src.getSetCookie()) h.append("Set-Cookie", cookie);
  }
  return h;
}
