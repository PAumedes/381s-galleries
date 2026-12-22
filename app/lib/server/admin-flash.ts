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

export function flashCookie(
  request: Request,
  rowId: string,
  result: Flashed,
): string {
  const value = encodeURIComponent(JSON.stringify({ rowId, result }));
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return `${NAME}=${value}; Path=/admin; Max-Age=${TTL_SECONDS}; HttpOnly; SameSite=Lax${secure}`;
}

/** The flashed result of row `rowId`, if any (anything malformed is none). */
export function readFlash<T extends Flashed>(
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
