import { NOSNIFF, textResponse } from "./http";
import { legacyRedirect } from "./legacy-redirect";
import { secureBareResponse } from "./security-headers";
import { classifyHost, parseBaseDomains } from "./tenant-host";

/**
 * Search engines see ONE thing of this site: the homepage of the platform apex
 * and its privacy page (T7.14). Everything else, on every other host, stays
 * closed. Both rules fail closed: open only on an exact match.
 */
export const APEX_INDEXABLE_PATHS = ["/", "/privacy"] as const;

/** What a crawler must fetch to render those pages (and show their icon). */
const RENDER_PREFIXES = [
  "/assets/",
  "/brand/studio-logo/",
  "/favicon",
  "/apple-touch-icon",
  "/shots-icon", // the platform's own mark
];

const CLOSED = "User-agent: *\nDisallow: /\n";
// `$` ends the URL: a query string or a longer path stays disallowed.
const APEX = [
  "User-agent: *",
  ...APEX_INDEXABLE_PATHS.map((p) => `Allow: ${p}$`),
  ...RENDER_PREFIXES.map((p) => `Allow: ${p}`),
  "Disallow: /",
  "",
].join("\n");

/** The apex of a multi-tenant deploy that is served there, not redirected. */
function servesApex(request: Request, env: Env): boolean {
  const bases = parseBaseDomains(env.TENANT_BASE_DOMAIN);
  if (bases === null || legacyRedirect(request, env)) return false;
  return classifyHost(new URL(request.url).host, bases).kind === "apex";
}

/**
 * `/robots.txt` of any host, `null` for any other path. There is no static
 * file: Workers Static Assets would serve it on every host before the Worker.
 */
export function robotsTxt(request: Request, env: Env): Response | null {
  if (new URL(request.url).pathname !== "/robots.txt") return null;
  return secureBareResponse(
    textResponse(servesApex(request, env) ? APEX : CLOSED, 200, {
      "Cache-Control": "max-age=0, must-revalidate",
      ...NOSNIFF,
    }),
  );
}

/** Whether an apex page reply may be indexed: a 200 of an exact, bare URL. */
export function isIndexableApexReply(
  request: Request,
  status: number,
): boolean {
  const { pathname, search } = new URL(request.url);
  const paths: readonly string[] = APEX_INDEXABLE_PATHS;
  return status === 200 && search === "" && paths.includes(pathname);
}
