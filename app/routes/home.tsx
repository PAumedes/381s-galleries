import { env } from "cloudflare:workers";

import { HomePage } from "../components/HomePage";
import { getStudioName } from "../lib/server/admin";
import { tenantContext } from "../lib/server/context";
import { loadHome } from "../lib/server/home";
import { publicOrigin } from "../lib/server/public-url";
import { homeMeta } from "../lib/og";
import type { Route } from "./+types/home";
import { PRIVATE_NO_STORE } from "../lib/server/http";

export function meta({ loaderData }: Route.MetaArgs) {
  return homeMeta(
    loaderData.items[0] ? { coverId: loaderData.items[0].cover.id } : null,
    { studio: loaderData.studioName, origin: loaderData.origin },
  );
}

// The list depends on live gallery state (PIN, status): never cache it.
export function headers() {
  return { "Cache-Control": PRIVATE_NO_STORE };
}

export async function loader({ request, context }: Route.LoaderArgs) {
  // No tenant on the request fails here (context.get throws): never tenant #1.
  const tenant = context.get(tenantContext);
  const [studioName, home] = await Promise.all([
    getStudioName(env, tenant, request),
    loadHome(env, tenant.id),
  ]);
  return {
    studioName,
    origin: publicOrigin(env, tenant, request),
    items: home.items,
  };
}

export default function Home({ loaderData }: Route.ComponentProps) {
  return <HomePage items={loaderData.items} />;
}
