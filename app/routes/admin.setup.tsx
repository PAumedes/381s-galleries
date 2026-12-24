import { env } from "cloudflare:workers";
import { useActionData } from "react-router";

import { SetupView } from "../components/admin/SetupView";
import {
  adminAction,
  adminHeaders,
  parseDriveFolderId,
} from "../lib/server/admin";
import { galleryUsage } from "../lib/server/gallery-cap";
import {
  homeListing,
  saveHomeListing,
} from "../lib/server/admin-setup/home-listing";
import { saveBrand } from "../lib/server/admin-setup/brand";
import { tenantIdOf, type TenantRef } from "../lib/server/tenant";
import { getTenantBrand } from "../lib/server/tenant-brand";
import { timezoneGroups } from "../lib/server/timezone-options";
import { requestT } from "../i18n/dictionaries";
import { getRequestLang } from "../i18n/lang";
import type { TFunction } from "../i18n/t";
import { requireAdmin } from "../lib/server/auth";
import { tenantContext } from "../lib/server/context";
import { getTenantDrive } from "../lib/server/drive-factory";
import { DriveError, FOLDER_MIME } from "../lib/server/drive-types";
import type { DriveClient } from "../lib/server/drive-types";
import {
  isLogoVariant,
  getLogoVersions,
  resetLogos,
  saveLogo,
} from "../lib/server/logo";
import {
  LOGO_ERRORS,
  readLogoFile,
  readLogoForm,
} from "../lib/server/logo-form";
import {
  folderHandle,
  ignoredFolders,
  reincludeByHandle,
} from "../lib/server/gallery-delete";
import { isGoogleConnectedFor } from "../lib/server/google-auth";
import { disconnectGoogleFor } from "../lib/server/google-token";
import {
  getTenantCount,
  getTenantSetting,
  putTenantSetting,
  SETTINGS_KEYS,
} from "../lib/server/settings";
import { resetChangesToken } from "../lib/server/sync-state";
import { sweepIntent } from "../lib/server/orphan-sweep-action";
import { hasLegacyKeys } from "../lib/server/r2-keys";
import { legacyIntent } from "../lib/server/r2-legacy-action";
import type { LegacyState } from "../lib/server/r2-legacy-action";
import type { SweepState } from "../lib/server/orphan-sweep-action";
import { runRecordedSync, SyncBudgetError } from "../lib/server/sync";
import type { SyncResult } from "../lib/server/sync";
import { nowIso } from "../db";
import { warmProgress } from "../lib/server/warm";
import type { LastError } from "./admin";
import type { Route } from "./+types/admin.setup";

export const headers = () => adminHeaders();

/**
 * The sync state, the Google connection, the root and the tombstones are the
 * request's tenant's (T7.2d), and so are the studio name, the logo, the cache
 * progress count and the orphan-sweep state; R2 keys carry the tenant prefix
 * (T7.3), and `legacyKeys` says whether the legacy-key steps apply (tenant #1).
 */
export async function setupData(request: Request, e: Env, tenant: TenantRef) {
  const tenantId = tenantIdOf(tenant);
  await requireAdmin(request, e, tenantId);
  const raw = await getTenantSetting(e, tenantId, SETTINGS_KEYS.syncLastError);
  let lastError: LastError | null = null;
  try {
    const v = raw ? (JSON.parse(raw) as Partial<LastError>) : null;
    if (typeof v?.at === "string" && typeof v.message === "string")
      lastError = { at: v.at, message: v.message };
  } catch {
    /* ignore corrupt value */
  }
  const mock = e.DRIVE_MODE === "mock";
  const brand = await getTenantBrand(e, tenant, request);
  return {
    mock,
    connected: await isGoogleConnectedFor(e, tenantId),
    rootName:
      (await getTenantSetting(e, tenantId, SETTINGS_KEYS.driveRootName)) ??
      null,
    studioName: brand.name,
    homeListing: await homeListing(e, tenantId),
    timezone: brand.timezone,
    timezoneGroups: timezoneGroups(brand.timezone, getRequestLang(request)),
    lastSyncAt:
      (await getTenantSetting(e, tenantId, SETTINGS_KEYS.syncLastOk)) ?? null,
    cacheWarm: await warmProgress(e, tenantId),
    legacyKeys: hasLegacyKeys(tenantId),
    logo: await getLogoVersions(e, tenantId),
    lastError,
    // Count only: the sync keeps it until a run finishes with no conflict.
    conflicts: await getTenantCount(e, tenantId, SETTINGS_KEYS.syncConflicts),
    // Galleries used / allowed (the cap is set by the platform owner) and the folders left out by it.
    galleryUsage: await galleryUsage(e, tenantId),
    capped: await getTenantCount(e, tenantId, SETTINGS_KEYS.syncCapped),
    // Opaque handles only: Drive ids never reach the browser.
    ignoredFolders: await Promise.all(
      (await ignoredFolders(e, tenantId)).map(async (f) => ({
        handle: await folderHandle(e, f.driveFolderId),
        deletedAt: f.deletedAt,
      })),
    ),
  };
}

export interface SetupActionResult {
  intent: string;
  ok: boolean;
  error?: string;
  message?: string;
  result?: SyncResult;
  /** Orphan cache sweep progress (T6.59). */
  sweep?: SweepState;
  /** Copy / delete-legacy progress of the R2 key move (T7.3): numbers only. */
  legacy?: LegacyState;
}

const fail = (intent: string, error: string): SetupActionResult => ({
  intent,
  ok: false,
  error,
});

async function saveRoot(
  e: Env,
  tenantId: string,
  drive: DriveClient,
  input: string,
  confirmed: boolean,
  t: TFunction,
): Promise<SetupActionResult> {
  const id = parseDriveFolderId(input);
  if (!id) return fail("root", t("admin.msg.folderUnrecognized"));
  let meta;
  try {
    meta = await drive.getMeta(id);
  } catch (err) {
    if (err instanceof DriveError && (err.status === 404 || err.status === 403))
      return fail("root", t("admin.msg.folderNotFound"));
    console.error(
      "root folder check failed",
      err instanceof Error ? err.name : "error",
    );
    return fail("root", t("admin.msg.driveError"));
  }
  if (meta.trashed) return fail("root", t("admin.msg.folderTrashed"));
  if (meta.mimeType !== FOLDER_MIME)
    return fail("root", t("admin.msg.notFolder"));
  const current = await getTenantSetting(
    e,
    tenantId,
    SETTINGS_KEYS.driveRootId,
  );
  if (current && current !== id && !confirmed)
    return fail("root", t("admin.msg.rootChangeConfirm"));
  await putTenantSetting(e, tenantId, SETTINGS_KEYS.driveRootId, id);
  if (current !== id) await resetChangesToken(e, tenantId);
  await putTenantSetting(e, tenantId, SETTINGS_KEYS.driveRootName, meta.name);
  return { intent: "root", ok: true, message: t("admin.msg.rootSaved") };
}

async function syncNow(
  e: Env,
  tenantId: string,
  drive: DriveClient,
  t: TFunction,
): Promise<SetupActionResult> {
  const last = Date.parse(
    (await getTenantSetting(e, tenantId, SETTINGS_KEYS.syncLastOk)) ?? "",
  );
  if (Number.isFinite(last) && Date.now() - last < 30_000)
    return fail("sync", t("admin.msg.syncedRecently"));
  try {
    const result = await runRecordedSync(e, tenantId, { drive, force: true });
    return { intent: "sync", ok: true, result };
  } catch (err) {
    console.error(
      "admin sync failed",
      err instanceof Error ? err.name : "error",
    );
    const message =
      err instanceof SyncBudgetError ? "budget exceeded" : "sync failed";
    await putTenantSetting(
      e,
      tenantId,
      SETTINGS_KEYS.syncLastError,
      JSON.stringify({ at: nowIso(), message }),
    ).catch(() => {});
    return fail("sync", t("admin.msg.syncFailed"));
  }
}

async function uploadLogo(
  e: Env,
  tenantId: string,
  form: FormData,
  t: TFunction,
): Promise<SetupActionResult> {
  const variant = form.get("variant");
  if (!isLogoVariant(variant))
    return fail("logo", t("admin.msg.unknownAction"));
  const file = await readLogoFile(form);
  if ("error" in file) return fail("logo", t(file.error));
  const saved = await saveLogo(e, tenantId, variant, file.bytes);
  if (!saved.ok) return fail("logo", t(LOGO_ERRORS[saved.error]));
  return { intent: "logo", ok: true, message: t("admin.msg.logoSaved") };
}

async function reinclude(
  e: Env,
  tenantId: string,
  form: FormData,
  t: TFunction,
): Promise<SetupActionResult> {
  if (form.get("confirm") !== "1")
    return fail("reinclude", t("admin.msg.reincludeConfirm"));
  const removed = await reincludeByHandle(
    e,
    tenantId,
    String(form.get("handle") ?? ""),
  );
  return removed
    ? { intent: "reinclude", ok: true, message: t("admin.msg.reincluded") }
    : fail("reinclude", t("admin.msg.stale"));
}

export async function setupAction(
  request: Request,
  e: Env,
  tenant: TenantRef,
  drive?: DriveClient,
): Promise<SetupActionResult> {
  const tenantId = tenantIdOf(tenant);
  await adminAction(request, e, tenantId);
  const t = requestT(request);
  const form = await readLogoForm(request);
  if (!form) return fail("logo", t("admin.msg.logoTooLarge"));
  const intent = String(form.get("intent") ?? "");
  switch (intent) {
    case "disconnect":
      await disconnectGoogleFor(e, tenantId);
      return { intent, ok: true, message: t("admin.msg.driveDisconnected") };
    case "root":
      return saveRoot(
        e,
        tenantId,
        drive ?? getTenantDrive(e, tenantId),
        String(form.get("folder") ?? ""),
        form.get("confirm") === "1",
        t,
      );
    case "sync":
      return syncNow(e, tenantId, drive ?? getTenantDrive(e, tenantId), t);
    case "studio":
      return saveBrand(e, tenantId, form, t);
    case "homeListed":
      return saveHomeListing(e, tenantId, form, t);
    case "reinclude":
      return reinclude(e, tenantId, form, t);
    case "sweepScan":
    case "sweepDelete":
      return sweepIntent(e, tenantId, intent, form, t);
    case "r2Copy":
    case "r2DeleteLegacy":
      return legacyIntent(e, tenantId, intent, form, t);
    case "logo":
      return uploadLogo(e, tenantId, form, t);
    case "logoReset":
      await resetLogos(e, tenantId);
      return { intent, ok: true, message: t("admin.msg.logoReset") };
    default:
      return fail(intent, t("admin.msg.unknownAction"));
  }
}

export async function loader({ request, context }: Route.LoaderArgs) {
  return setupData(request, env, context.get(tenantContext));
}

export async function action({ request, context }: Route.ActionArgs) {
  return setupAction(request, env, context.get(tenantContext));
}

export default function AdminSetup({ loaderData }: Route.ComponentProps) {
  const actionData = useActionData<typeof action>();
  return <SetupView data={loaderData} actionData={actionData} />;
}
