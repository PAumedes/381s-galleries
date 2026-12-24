import { PLATFORM_ICONS } from "../icons";
import { serveStudioLogo, studioOfLogoPath } from "./platform-home";
import { genericNotFound } from "./tenant-gate";

/** The pages of the platform apex (rendered by React Router, without a tenant). */
const APEX_PAGES = new Set(["/", "/privacy", "/privacidad"]);
/** The only static files those pages link. */
const APEX_FILES = new Set<string>(Object.values(PLATFORM_ICONS));

/**
 * What the Worker answers on the platform apex (T7.12) before React Router: an
 * ALLOW-list. `null` = one of the apex pages, render it; otherwise one of the
 * platform icons, the logo of a listed studio, or the generic 404 (admin, API, images, downloads, slugs,
 * other methods: the apex has no tenant and serves none of it).
 */
export async function apexResponse(
  request: Request,
  env: Env,
): Promise<Response | null> {
  if (request.method !== "GET" && request.method !== "HEAD")
    return genericNotFound();
  const { pathname } = new URL(request.url);
  if (APEX_PAGES.has(pathname)) return null;
  if (APEX_FILES.has(pathname)) return env.ASSETS.fetch(request);
  const studio = studioOfLogoPath(pathname);
  return studio === null
    ? genericNotFound()
    : serveStudioLogo(request, env, studio);
}
