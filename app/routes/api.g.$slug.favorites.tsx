import { env } from "cloudflare:workers";

import { tenantContext } from "../lib/server/context";

import {
  handleListFavorites,
  handleSetFavorite,
} from "../lib/server/favorites";
import type { Route } from "./+types/api.g.$slug.favorites";
import { methodNotAllowed } from "../lib/server/http";

export async function loader({ request, params, context }: Route.LoaderArgs) {
  return handleListFavorites(
    request,
    params.slug,
    env,
    context.get(tenantContext).id,
  );
}

export async function action({ request, params, context }: Route.ActionArgs) {
  if (request.method !== "POST") {
    return methodNotAllowed("POST");
  }
  return handleSetFavorite(
    request,
    params.slug,
    env,
    context.get(tenantContext).id,
  );
}
