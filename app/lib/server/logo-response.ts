import { NO_STORE, NOSNIFF } from "./http";
import type { LogoType } from "./logo-types";

/** 404 of the logo routes: nothing says which part was wrong. */
export const logoNotFound = () =>
  new Response("Not found", {
    status: 404,
    headers: { "Cache-Control": NO_STORE, ...NOSNIFF },
  });

/** A stored logo as a response (studio and client logos): inert even when opened directly. */
export function logoResponse(
  obj: Pick<R2ObjectBody, "body" | "size">,
  type: LogoType,
  cacheControl: string,
): Response {
  return new Response(obj.body, {
    headers: {
      "Content-Type": type,
      "Content-Length": String(obj.size),
      "Content-Disposition": "inline",
      "X-Content-Type-Options": "nosniff",
      // Even opened directly, an SVG here can not run script or load anything.
      "Content-Security-Policy":
        "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Cache-Control": cacheControl,
    },
  });
}
