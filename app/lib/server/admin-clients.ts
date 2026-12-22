import { and, asc, eq, sql } from "drizzle-orm";
import { redirect } from "react-router";
import { schema } from "../../db";
import { requestT } from "../../i18n/dictionaries";
import type { TFunction } from "../../i18n/t";
import { adminClientPath } from "../admin-paths";
import { adminAction, adminHeaders } from "./admin";
import { readFlash } from "./admin-flash";
import { fail, str } from "./admin-galleries/actions/shared";
import { inTenant, type RowRef } from "./admin-galleries/scope";
import { applyDefaultsIntent } from "./admin-clients/apply-defaults";
import { createIntent } from "./admin-clients/create";
import { deleteIntent } from "./admin-clients/delete";
import type { ClientActionResult } from "./admin-clients/errors";
import { logoRemoveIntent, logoSetIntent } from "./admin-clients/logo";
import { removePinIntent, setPinIntent } from "./admin-clients/pin";
import { saveIntent } from "./admin-clients/save";
import { requireAdmin } from "./auth";
import { readLogoForm } from "./logo-form";
import { getClient, listClients } from "./clients";
import { allTiffNoPreviewSql, homeCoverIdSql } from "./cover";
import { listClientAlbums } from "./home";
import { readablePin } from "./pin-columns";
import { forTenant } from "./tenant-db";

export type { ClientActionResult } from "./admin-clients/errors";

/** `/admin/clients`: the fields the list shows, nothing else. */
export async function clientsListData(
  request: Request,
  env: Env,
  tenantId: string,
) {
  await requireAdmin(request, env, tenantId);
  const t = requestT(request);
  const rows = await listClients(env, tenantId);
  return {
    clients: rows.map((c) => ({
      id: c.id,
      name: c.name,
      slug: c.slug,
      pageEnabled: c.pageEnabled,
      albumCount: c.albumCount,
    })),
    message:
      new URL(request.url).searchParams.get("deleted") === "1"
        ? t("admin.clients.msg.deleted")
        : null,
  };
}

/** `/admin/clients/:id`: the client and its albums (no Drive ids). 404 when unknown. */
export async function clientEditData(
  request: Request,
  env: Env,
  tenantId: string,
  ref: RowRef,
) {
  await requireAdmin(request, env, tenantId);
  const c = await getClient(env, tenantId, ref);
  if (!c) throw new Response("Not found", { status: 404 });
  // An old `/admin/clients/<id>` address: redirect to the slug one.
  if (
    typeof ref !== "string" &&
    c.slug.toLowerCase() !== ref.slug.toLowerCase()
  )
    throw redirect(adminClientPath(c.slug) + new URL(request.url).search, {
      status: 302,
      headers: adminHeaders(),
    });
  const g = schema.galleries;
  const rows = await forTenant(env, tenantId)
    .db.select({
      id: g.id,
      title: g.title,
      slug: g.slug,
      status: g.status,
      mode: g.mode,
      expiresAt: g.expiresAt,
      coverId: homeCoverIdSql(),
      pinned: sql<number>`${g.pinHash} IS NOT NULL`,
      tiffOnly: allTiffNoPreviewSql(),
    })
    .from(g)
    .where(and(inTenant(g, tenantId), eq(g.clientId, c.id)))
    .orderBy(asc(g.title), asc(g.slug));
  const now = Date.now();
  // A client PIN locks every album tile on the client page (T6.52).
  const clientPinned = c.pinHash !== null;
  const { listed, capped } = listClientAlbums(
    rows.map((r) => ({ ...r, pinned: clientPinned || !!r.pinned })),
    now,
  );
  const visible = listed.length;
  const albums = rows.map(({ id, title, slug, status, mode }) => ({
    id,
    title,
    slug,
    status,
    mode,
  }));
  const flash = readFlash<ClientActionResult>(request, c.id);
  return {
    ...(flash && { flash }),
    publicPage: {
      visible,
      ...(capped ? { capped: true as const } : {}),
      reason: !c.pageEnabled
        ? ("disabled" as const)
        : visible === 0
          ? ("none" as const)
          : null,
    },
    client: {
      id: c.id,
      name: c.name,
      slug: c.slug,
      pageEnabled: c.pageEnabled,
      defaultMode: c.defaultMode,
      defaultShowOnHome: c.defaultShowOnHome,
      /** Whether a PIN is set; the hash never leaves the server. */
      hasPin: clientPinned,
      /** Readable PIN for this admin page only; null = none, or not recoverable. */
      pin: await readablePin(
        env,
        { tenantId, table: "clients", rowId: c.id },
        c,
      ),
      /** Version token of the client's logo (null = none); never the R2 key. */
      logoV: c.logoV,
    },
    albums,
  };
}

/** POST /admin/clients (create). */
export async function createClientAction(
  request: Request,
  env: Env,
  tenantId: string,
): Promise<ClientActionResult> {
  await adminAction(request, env, tenantId);
  const t = requestT(request);
  const form = await readLogoForm(request);
  if (!form) return fail("create", t("admin.msg.invalidRequest"));
  return createIntent(env, tenantId, form, t);
}

/** POST /admin/clients/:slug: save | applyDefaults | pinSet | pinRemove | logo | delete. */
export async function clientAction(
  request: Request,
  env: Env,
  tenantId: string,
  id: string,
): Promise<ClientActionResult> {
  return (await clientRowAction(request, env, tenantId, id)).result;
}

/**
 * `clientAction` on the row `id`, or (null) on the one the form names in
 * `rowId`; then it also tells the row's slug once the action is done.
 */
export async function clientRowAction(
  request: Request,
  env: Env,
  tenantId: string,
  id: string | null,
) {
  await adminAction(request, env, tenantId);
  const t = requestT(request);
  // Body cap first: the logo upload is the one large body (same cap as
  // Ajustes), and the only multipart form; anything else over the cap is invalid.
  const form = await readLogoForm(request);
  if (!form) {
    const result = (request.headers.get("Content-Type") ?? "").startsWith(
      "multipart/form-data",
    )
      ? fail("logoSet", t("admin.msg.logoTooLarge"))
      : fail("", t("admin.msg.invalidRequest"));
    return { result, rowId: id ?? "", rowSlug: null };
  }
  const rowId = id ?? str(form, "rowId");
  let slug: string | null = null;
  if (id === null) {
    const c = await getClient(env, tenantId, rowId);
    if (!c) throw new Response("Not found", { status: 404 });
    slug = c.slug;
  }
  const result = await runIntent(env, tenantId, rowId, form, t);
  const renamed = slug !== null && result.intent === "save" && result.ok;
  return {
    result,
    rowId,
    rowSlug: renamed ? str(form, "slug").trim().toLowerCase() : slug,
  };
}

async function runIntent(
  env: Env,
  tenantId: string,
  id: string,
  form: FormData,
  t: TFunction,
): Promise<ClientActionResult> {
  const intent = str(form, "intent");
  switch (intent) {
    case "save":
      return saveIntent(env, tenantId, id, form, t);
    case "applyDefaults":
      return applyDefaultsIntent(env, tenantId, id, form, t);
    case "pinSet":
      return setPinIntent(env, tenantId, id, form, t);
    case "pinRemove":
      return removePinIntent(env, tenantId, id, t);
    case "logoSet":
      return logoSetIntent(env, tenantId, id, form, t);
    case "logoRemove":
      return logoRemoveIntent(env, tenantId, id, t);
    case "delete":
      return deleteIntent(env, tenantId, id, form, t);
    default:
      return fail(intent, t("admin.msg.unknownAction"));
  }
}
