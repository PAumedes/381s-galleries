import { RouterContextProvider, createRequestHandler } from "react-router";
import {
  apexContext,
  executionContext,
  nonceContext,
  tenantContext,
} from "../app/lib/server/context";
import { serveOAuthCallback } from "../app/lib/server/google-auth";
import { isOAuthCallbackRequest } from "../app/lib/server/google-oauth-callback";
import { oldHostRedirect } from "../app/lib/server/old-host-redirect";
import { apexResponse } from "../app/lib/server/apex";
import { rootIconResponse } from "../app/lib/server/platform-icons";
import {
  isIndexableApexReply,
  robotsTxt,
} from "../app/lib/server/apex-indexing";
import { gateTenant } from "../app/lib/server/tenant-gate";
import { assertDistinctSecrets } from "../app/lib/server/crypto";
import {
  applySecurityHeaders,
  makeNonce,
} from "../app/lib/server/security-headers";
import { adminAssetResponse } from "../app/lib/server/admin-assets";
import { legacyRedirect } from "../app/lib/server/legacy-redirect";
import { dispatchScheduled } from "../app/lib/server/scheduled";

const requestHandler = createRequestHandler(
  () => import("virtual:react-router/server-build"),
  import.meta.env.MODE,
);

export default {
  async fetch(request, env, ctx) {
    // Before any redirect or host check: every host answers it, unknown ones
    // too (a 404 here would tell a crawler that everything is allowed).
    const robots = robotsTxt(request, env);
    if (robots) return robots;
    // /favicon.ico and friends: before any redirect or tenant lookup.
    const icon = rootIconResponse(request, env);
    if (icon) return icon;
    // Old hostnames redirect before anything else (React Router, /img, API).
    const moved = legacyRedirect(request, env);
    if (moved) return moved;
    // The ONE fixed OAuth callback host (T7.5) is not necessarily a tenant host:
    // answer it before the tenant gate; the tenant comes from the signed state.
    if (isOAuthCallbackRequest(request, env)) {
      assertDistinctSecrets(env);
      return applySecurityHeaders(await serveOAuthCallback(request, env), {
        nonce: makeNonce(),
        mock: env.DRIVE_MODE === "mock",
      });
    }
    // Opt-in (LEGACY_HOST_REDIRECT=1): tenant #1's old custom host redirects
    // to its subdomain (T7.10); every other host falls through to the gate.
    const oldHost = await oldHostRedirect(request, env);
    if (oldHost) return oldHost;
    // Host -> tenant (T7.1). TENANT_BASE_DOMAIN unset = legacy single-tenant
    // mode: tenant #1, no query. Unknown/reserved hosts get a generic 404.
    const gate = await gateTenant(request, env);
    if ("response" in gate) return gate.response;
    const context = new RouterContextProvider();
    if ("apex" in gate) {
      // The platform apex (T7.12) has no tenant: only its allow-listed paths.
      const answered = await apexResponse(request, env);
      if (answered) return answered;
      context.set(apexContext, gate.apex);
    } else {
      // Admin-only JS: Static Assets runs the Worker first for /admin-assets/*
      // (wrangler.jsonc); only a verified admin gets the file.
      const adminAsset = await adminAssetResponse(request, env, gate.tenant.id);
      if (adminAsset) return adminAsset;
      context.set(tenantContext, gate.tenant);
    }
    // Config error (reused secret): fail loudly rather than run with it.
    assertDistinctSecrets(env);
    const nonce = makeNonce();
    context.set(executionContext, ctx);
    context.set(nonceContext, nonce);
    const res = await requestHandler(request, context);
    const secured = applySecurityHeaders(res, {
      nonce,
      mock: env.DRIVE_MODE === "mock",
    });
    // Of the apex, only its bare homepage and privacy page are indexable.
    if ("apex" in gate && !isIndexableApexReply(request, res.status))
      secured.headers.set("X-Robots-Tag", "noindex");
    return secured;
  },
  async scheduled(controller, env, ctx) {
    assertDistinctSecrets(env);
    // The one "* * * * *" trigger (T7.6): change check, sync and R2 warm for
    // every tenant (cron-tick.ts). The promise rejects on failure so the run
    // is reported as failed.
    ctx.waitUntil(dispatchScheduled(controller.cron, env));
  },
} satisfies ExportedHandler<Env>;
