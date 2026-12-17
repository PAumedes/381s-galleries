import type { TFunction } from "../../../i18n/t";
import { str } from "../admin-galleries/actions/shared";
import { tenantIdField } from "./fields";
import { parseCounters } from "../r2-walk";
import { deleteTenantStep, TenantDeleteError } from "../tenant-delete";
import { clearTenantCache } from "../tenant-resolve";
import {
  accepted,
  notFound,
  refuse,
  type DeleteTotals,
  type TenantsActionResult,
} from "./result";

const INTENT = "delete";
const EMPTY: DeleteTotals = { rows: 0, objects: 0, steps: 0 };
const cap = (n: number) => Math.min(n, Number.MAX_SAFE_INTEGER);

/**
 * One step of the resumable tenant delete (see tenant-delete.ts). The form
 * posts the typed subdomain and the progress so far on every step; the answer
 * carries the new progress (numbers only) and `done`. A failure answers
 * generically (the detail goes to the log as an error name) and keeps the
 * progress, so the same form simply continues.
 */
export async function deleteTenantIntent(
  env: Env,
  form: FormData,
  t: TFunction,
): Promise<TenantsActionResult> {
  const id = tenantIdField(form);
  const totals = parseCounters(str(form, "totals"), EMPTY);
  const resume = { done: false, totals };
  try {
    const step = await deleteTenantStep(env, id, str(form, "confirm"));
    const next: DeleteTotals = {
      rows: cap(totals.rows + step.rows),
      objects: cap(totals.objects + step.objects),
      steps: cap(totals.steps + 1),
    };
    if (step.done) clearTenantCache();
    return {
      ...accepted(
        INTENT,
        t(
          step.done
            ? "admin.tenants.msg.deleted"
            : "admin.tenants.msg.deleting",
        ),
        id,
      ),
      del: { done: step.done, totals: next },
    };
  } catch (err) {
    if (err instanceof TenantDeleteError) {
      if (err.code === "invalid") throw notFound();
      if (err.code === "stuck")
        return {
          ...refuse(INTENT, t("admin.tenants.msg.deleteStuck"), undefined, id),
          stuck: true,
          del: resume,
        };
      return err.code === "owner"
        ? refuse(INTENT, t("admin.tenants.msg.ownerProtected"), undefined, id)
        : refuse(
            INTENT,
            t("admin.msg.checkFields"),
            { confirm: t("admin.tenants.msg.confirmMismatch") },
            id,
          );
    }
    console.error(
      "tenant delete step failed",
      err instanceof Error ? err.name : "error",
    );
    return {
      ...refuse(INTENT, t("admin.tenants.msg.deleteFailed"), undefined, id),
      del: resume,
    };
  }
}
