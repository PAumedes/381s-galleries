import { env } from "cloudflare:workers";

import { GalleryList } from "../components/admin/GalleryList";
import { GalleryCapNotice } from "../components/admin/GalleryCapNotice";
import { WizardBanner } from "../components/admin/wizard/WizardBanner";
import { parseListQuery } from "../lib/admin-gallery";
import { requestT } from "../i18n/dictionaries";
import { useT } from "../i18n/use-t";
import type { MessageKey } from "../i18n/t";
import { adminHeaders } from "../lib/server/admin";
import { listGalleries } from "../lib/server/admin-galleries";
import { countGalleryTotals } from "../lib/server/admin-galleries/list";
import { listClientChoices } from "../lib/server/admin-galleries/client-choices";
import { requireAdmin } from "../lib/server/auth";
import { tenantContext } from "../lib/server/context";
import { isGoogleConnectedFor } from "../lib/server/google-auth";
import { wizardBannerVisible } from "../lib/server/admin-wizard";
import { galleryCap } from "../lib/server/gallery-cap";
import {
  getTenantSettings,
  parseCount,
  SETTINGS_KEYS,
} from "../lib/server/settings";
import type { Route } from "./+types/admin._index";

/** `?reason=` codes from the Google callback -> message keys. */
const REASON_KEYS: Record<string, MessageKey> = {
  denied: "admin.google.denied",
  state: "admin.google.state",
  exchange: "admin.google.exchange",
  no_refresh_token: "admin.google.no_refresh_token",
  scope: "admin.google.scope",
};

export async function loader({ request, context }: Route.LoaderArgs) {
  return adminIndexData(request, env, context.get(tenantContext).id);
}

export async function adminIndexData(
  request: Request,
  env: Env,
  tenantId: string,
) {
  await requireAdmin(request, env, tenantId);
  const q = new URL(request.url).searchParams;
  const t = requestT(request);
  const flag = q.get("google");
  const reason = q.get("reason");
  const message =
    q.get("deleted") === "1"
      ? t("admin.msg.galleryDeleted")
      : flag === "connected"
        ? t("admin.google.connected")
        : flag === "error"
          ? t(
              reason !== null && Object.hasOwn(REASON_KEYS, reason)
                ? REASON_KEYS[reason]!
                : "admin.google.error",
            )
          : null;
  const { filter, q: search, clientFilter } = parseListQuery(q);
  // Independent reads, sent together: the page waits for the slowest one, not
  // for each round trip to D1 in turn.
  const [connected, totals, notes, clients, galleries, cap] = await Promise.all(
    [
      isGoogleConnectedFor(env, tenantId),
      countGalleryTotals(env, tenantId),
      getTenantSettings(env, tenantId, [
        SETTINGS_KEYS.driveRootName,
        SETTINGS_KEYS.syncCapped,
      ]),
      listClientChoices(env, tenantId, clientFilter || null),
      listGalleries(env, tenantId, filter, search, clientFilter),
      galleryCap(env, tenantId),
    ],
  );
  return {
    connected,
    message,
    filter,
    q: search,
    clientFilter,
    clients,
    galleries,
    total: totals.all,
    // The wizard counts galleries that are not archived, like its step 4.
    wizard: await wizardBannerVisible(env, tenantId, {
      connected,
      galleries: totals.active,
    }),
    rootName: notes.get(SETTINGS_KEYS.driveRootName) ?? null,
    galleryUsage: { count: totals.all, max: cap },
    capped: parseCount(notes.get(SETTINGS_KEYS.syncCapped)),
  };
}

export const headers = () => adminHeaders();

export default function AdminIndex({ loaderData }: Route.ComponentProps) {
  const t = useT();
  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-title text-ink">{t("admin.nav.galleries")}</h1>
      {loaderData.message && (
        <p role="status" className="border-ink border p-3 text-small">
          {loaderData.message}
        </p>
      )}
      <GalleryCapNotice
        usage={loaderData.galleryUsage}
        capped={loaderData.capped}
      />
      {loaderData.wizard && <WizardBanner />}
      <GalleryList
        galleries={loaderData.galleries}
        filter={loaderData.filter}
        q={loaderData.q}
        clientFilter={loaderData.clientFilter}
        clients={loaderData.clients}
        total={loaderData.total}
        rootName={loaderData.rootName}
      />
    </div>
  );
}
