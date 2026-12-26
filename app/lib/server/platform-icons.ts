import { PLATFORM_ICONS, STUDIO_ICONS } from "../icons";
import { classifyHost, parseBaseDomains } from "./tenant-host";

/** Paths browsers ask for on their own, whatever the page links. */
const ROOT_PROBES = new Map([
  [STUDIO_ICONS.ico, PLATFORM_ICONS.ico],
  [STUDIO_ICONS.touch, PLATFORM_ICONS.touch],
]);

/**
 * Static Assets runs the Worker first for the root probes (wrangler.jsonc): the
 * platform apex answers them with its own icon; every other host gets the file
 * as before. `null` = not a probe, or an apex request that is not a read.
 */
export function rootIconResponse(
  request: Request,
  env: { TENANT_BASE_DOMAIN?: string; ASSETS: Fetcher },
): Promise<Response> | null {
  const url = new URL(request.url);
  const platformIcon = ROOT_PROBES.get(url.pathname);
  if (platformIcon === undefined) return null;
  const bases = parseBaseDomains(env.TENANT_BASE_DOMAIN) ?? [];
  if (classifyHost(url.host, bases).kind !== "apex")
    return env.ASSETS.fetch(request);
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  return env.ASSETS.fetch(new Request(new URL(platformIcon, url), request));
}
