import type { TFunction } from "../../../i18n/t";
import { TENANT_1_ID } from "../../constants";
import { isTenantId } from "../r2-keys";
import { str } from "../admin-galleries/actions/shared";
import { forPlatform } from "../tenant-db";
import { emailField, type FieldErrors } from "./fields";
import { accepted, notFound, refuse, type TenantsActionResult } from "./result";

/** Add an admin email to a tenant (idempotent). The email is folded as T7.4 compares it. */
export async function addAdminIntent(
  env: Env,
  form: FormData,
  t: TFunction,
): Promise<TenantsActionResult> {
  const intent = "adminAdd";
  const id = str(form, "id");
  if (!isTenantId(id)) throw notFound();
  const errors: FieldErrors = {};
  const email = emailField(form, t, errors);
  if (email === undefined)
    return refuse(intent, t("admin.msg.checkFields"), errors, id);
  const db = forPlatform(env);
  const exists = await db
    .prepare("SELECT 1 AS ok FROM tenants WHERE id = ?1")
    .bind(id)
    .first();
  if (!exists) throw notFound();
  await db
    .prepare(
      "INSERT OR IGNORE INTO tenant_admins (email, tenant_id) VALUES (?1, ?2)",
    )
    .bind(email, id)
    .run();
  return accepted(intent, t("admin.tenants.msg.adminAdded"), id);
}

/**
 * Remove an admin. ONE statement decides: a tenant other than #1 keeps at
 * least one admin (two removals at once cannot both pass: writes are
 * serialised, the second sees one row left). Tenant #1 may lose its last row:
 * its owner also comes in through ADMIN_EMAIL.
 */
export async function removeAdminIntent(
  env: Env,
  form: FormData,
  t: TFunction,
): Promise<TenantsActionResult> {
  const intent = "adminRemove";
  const id = str(form, "id");
  if (!isTenantId(id)) throw notFound();
  const errors: FieldErrors = {};
  const email = emailField(form, t, errors);
  if (email === undefined)
    return refuse(intent, t("admin.msg.checkFields"), errors, id);
  const db = forPlatform(env);
  const res = await db
    .prepare(
      `DELETE FROM tenant_admins WHERE tenant_id = ?1 AND email = ?2
       AND (?1 = ?3 OR (SELECT COUNT(*) FROM tenant_admins WHERE tenant_id = ?1) > 1)`,
    )
    .bind(id, email, TENANT_1_ID)
    .run();
  if (res.meta.changes)
    return accepted(intent, t("admin.tenants.msg.adminRemoved"), id);
  const there = await db
    .prepare(
      "SELECT 1 AS ok FROM tenant_admins WHERE tenant_id = ?1 AND email = ?2",
    )
    .bind(id, email)
    .first();
  return refuse(
    intent,
    there
      ? t("admin.tenants.msg.lastAdmin")
      : t("admin.tenants.msg.adminNotFound"),
    undefined,
    id,
  );
}
