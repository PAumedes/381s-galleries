import { env } from "cloudflare:workers";
import { Outlet } from "react-router";

import { metaT, type MetaMatches } from "../i18n/meta";

import { AdminShell } from "../components/admin/AdminShell";
import { adminHeaders } from "../lib/server/admin";
import { isPlatformTenant } from "../lib/server/admin-tenants";
import { tenantContext } from "../lib/server/context";
import { requireAdmin } from "../lib/server/auth";
import { isGoogleConnectedFor } from "../lib/server/google-auth";
import { getTenantSetting, SETTINGS_KEYS } from "../lib/server/settings";
import type { Route } from "./+types/admin";

export const headers = () => adminHeaders();
export const meta = ({ matches }: MetaMatches) => [
  { title: metaT(matches)("admin.meta.admin") },
  { name: "robots", content: "noindex, nofollow" },
];

export interface LastError {
  at: string;
  message: string;
}

function parseLastError(raw: string | undefined): LastError | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<LastError> | null;
    if (typeof v?.at === "string" && typeof v.message === "string")
      return { at: v.at, message: v.message };
  } catch {
    /* corrupt value: treat as none */
  }
  return null;
}

export async function adminLayoutData(
  request: Request,
  e: Pick<
    Env,
    | "DB"
    | "DRIVE_MODE"
    | "ADMIN_EMAIL"
    | "TOKEN_KEY"
    | "GOOGLE_CLIENT_ID"
    | "GOOGLE_CLIENT_SECRET"
  > &
    Partial<Pick<Env, "ALLOW_DEV_ADMIN" | "ACCESS_TEAM_DOMAIN" | "ACCESS_AUD">>,
  tenantId: string,
) {
  await requireAdmin(request, e, tenantId);
  const mock = e.DRIVE_MODE === "mock";
  return {
    mock,
    connected: await isGoogleConnectedFor(e, tenantId),
    lastSyncAt:
      (await getTenantSetting(e, tenantId, SETTINGS_KEYS.syncLastOk)) ?? null,
    lastError: parseLastError(
      await getTenantSetting(e, tenantId, SETTINGS_KEYS.syncLastError),
    ),
  };
}

export async function loader({ request, context }: Route.LoaderArgs) {
  const tenantId = context.get(tenantContext).id;
  return {
    ...(await adminLayoutData(request, env, tenantId)),
    // Shows the Studios link; the page itself re-checks on every request.
    platformOwner: isPlatformTenant(env, tenantId),
  };
}

export default function AdminLayout({ loaderData }: Route.ComponentProps) {
  return (
    <AdminShell status={loaderData}>
      <Outlet />
    </AdminShell>
  );
}
