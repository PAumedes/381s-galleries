import { data } from "react-router";

/**
 * The result of a save that had to redirect (the slug in the address changed),
 * carried to the next page in a short-lived cookie written by the server.
 */
const NAME = "admin_flash";
const TTL_SECONDS = 10;

interface Flashed {
  intent: string;
  ok: boolean;
}

/** `Set-Cookie` for the flash cookie (empty value and age 0 = remove it). */
function cookie(request: Request, value: string, maxAge: number): string {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return `${NAME}=${value}; Path=/admin; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure}`;
}

export function flashCookie(
  request: Request,
  rowId: string,
  result: Flashed,
): string {
  const value = encodeURIComponent(JSON.stringify({ rowId, result }));
  return cookie(request, value, TTL_SECONDS);
}

/** The flashed result of row `rowId`, if any (anything malformed is none). */
function readFlash<T extends Flashed>(
  request: Request,
  rowId: string,
): T | undefined {
  const cookie = (request.headers.get("Cookie") ?? "")
    .split(";")
    .map((c) => c.trim())
    .find((c) => c.startsWith(`${NAME}=`));
  if (!cookie) return undefined;
  try {
    const flash = JSON.parse(
      decodeURIComponent(cookie.slice(NAME.length + 1)),
    ) as { rowId?: unknown; result?: T } | null;
    return flash?.rowId === rowId ? flash.result : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The flash of row `rowId`, shown once: with it, the response headers that
 * remove the cookie (to spread into a page's data, then `withInit`).
 */
export function takeFlash<T extends Flashed>(
  request: Request,
  rowId: string,
): { flash?: T; init?: { headers: Record<string, string> } } {
  const flash = readFlash<T>(request, rowId);
  if (!flash) return {};
  return { flash, init: { headers: { "Set-Cookie": cookie(request, "", 0) } } };
}

/** A route loader's return for page data that may carry response headers. */
export function withInit<P extends { init?: ResponseInit }>(payload: P) {
  const { init, ...rest } = payload;
  return init ? data(rest, init) : rest;
}
