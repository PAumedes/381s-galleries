import { NOSNIFF, textResponse } from "./http";
import { legacyRedirect } from "./legacy-redirect";
import { secureBareResponse } from "./security-headers";
import { classifyHost, parseBaseDomains } from "./tenant-host";

/**
 * Search engines see ONE thing of this site: the homepage of the platform apex
 * and its privacy page (T7.14). The apex links to each studio's homepage, so
 * those may be fetched only to read their `noindex` (a disallowed address can
 * still be listed, bare). Everything else stays closed. All rules fail closed:
 * open only on an exact match.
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

/** The only crawlers anything is opened to. */
const ENGINES = ["Googlebot", "Googlebot-Image", "Bingbot"];

const CLOSED = "User-agent: *\nDisallow: /\n";
/** The engines' own group (they then ignore `*`); everyone else stays closed. */
const openTo = (allow: string[]) =>
  [
    ...ENGINES.map((name) => `User-agent: ${name}`),
    ...allow.map((rule) => `Allow: ${rule}`),
    "Disallow: /",
    "",
    CLOSED,
  ].join("\n");

// `$` ends the URL: a query string or a longer path stays disallowed.
const APEX = openTo([
  ...APEX_INDEXABLE_PATHS.map((p) => `${p}$`),
  ...RENDER_PREFIXES,
]);
const STUDIO = openTo(["/$"]);

/**
 * "apex" and "studio" (one label under the base domain) exist in multi-tenant
 * mode only, and never on a host that is redirected away. No query.
 */
export function searchHostKind(
  request: Request,
  env: Env,
): "apex" | "studio" | "closed" {
  const bases = parseBaseDomains(env.TENANT_BASE_DOMAIN);
  if (bases === null || legacyRedirect(request, env)) return "closed";
  const { kind } = classifyHost(new URL(request.url).host, bases);
  if (kind === "apex") return "apex";
  return kind === "label" ? "studio" : "closed";
}

const ROBOTS = { apex: APEX, studio: STUDIO, closed: CLOSED };

/**
 * `/robots.txt` of any host, `null` for any other path. There is no static
 * file: Workers Static Assets would serve it on every host before the Worker.
 */
export function robotsTxt(request: Request, env: Env): Response | null {
  if (new URL(request.url).pathname !== "/robots.txt") return null;
  return secureBareResponse(
    textResponse(ROBOTS[searchHostKind(request, env)], 200, {
      "Cache-Control": "max-age=0, must-revalidate",
      ...NOSNIFF,
    }),
  );
}

/** A 200 of an exact, bare apex page, or an image (studio logo, icon). */
function mayBeIndexed(url: URL, res: Response): boolean {
  if (res.status !== 200) return false;
  if (res.headers.get("Content-Type")?.startsWith("image/")) return true;
  const paths: readonly string[] = APEX_INDEXABLE_PATHS;
  return url.search === "" && paths.includes(url.pathname);
}

/**
 * The last word on every reply: `noindex` on whatever a crawler could reach
 * and must not list. Other replies are returned as they are.
 */
export function withSearchRules(
  request: Request,
  env: Env,
  res: Response,
): Response {
  const url = new URL(request.url);
  const kind = searchHostKind(request, env);
  const hidden =
    (kind === "apex" && !mayBeIndexed(url, res)) ||
    (kind === "studio" && url.pathname === "/");
  if (!hidden) return res;
  const copy = new Response(res.body, res);
  copy.headers.set("X-Robots-Tag", "noindex");
  return copy;
}
