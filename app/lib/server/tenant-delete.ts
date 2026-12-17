import { TENANT_1_ID } from "../constants";
import { R2_DELETE_MAX, tenantPrefix } from "./r2-keys";
import { forPlatform, forTenant } from "./tenant-db";

/**
 * Deleting a whole tenant (T7.8): every row it has in every table, then its R2
 * prefix `t/<tenantId>/`, then the `tenants` row itself.
 *
 * It runs in STEPS because an invocation on Workers Free may make 50 D1
 * queries and subrequests together (each R2 call counts too) and a statement
 * binds at most 100 parameters. A step spends at most `maxCalls`
 * (`TENANT_DELETE_STEP_CALLS`, 40: the route's own admin lookups use the rest
 * of the 50), deletes what it can and says whether it is `done`. Nothing is
 * stored between steps: what is left in D1 and R2 IS the progress, so a step
 * can be repeated, interrupted or run twice at once. The `tenants` row goes
 * last; its NO ACTION foreign keys make D1 itself refuse that delete while any
 * row of any table still names the tenant (a sync or a visitor writing in the
 * meantime), and that refusal is just "not done yet".
 *
 * Legacy (unprefixed) R2 keys belong to tenant #1 only; tenant #1 is refused,
 * so they are never listed or deleted here.
 */

/**
 * Every table with a `tenant_id` column, in the order its rows are deleted
 * (children before parents; the schema test checks the FKs, and that no table
 * is missing). Nothing is exempt here: `settings` (Google tokens, brand) and
 * `ignored_folders` go too. The first two go first on purpose: no admin can
 * act and the cron has no token to sync with while the rest is removed;
 * `rate_limits` is written by every public request, so it goes late.
 */
export const TENANT_DELETE_ORDER = [
  "tenant_admins",
  "settings",
  "photo_approvals",
  "favorites",
  "downloads",
  "gallery_views",
  "visitors",
  "photo_versions",
  "delivery_rounds",
  "photos",
  "galleries",
  "clients",
  "ignored_folders",
  "rate_limits",
] as const;

/** D1 queries + R2 calls one step may make. */
export const TENANT_DELETE_STEP_CALLS = 40;
/** Rows per DELETE statement: two bound parameters, a bounded write. */
export const TENANT_DELETE_ROWS = 300;
/**
 * Calls kept back so a step that empties everything can remove the tenant row
 * (1) and sweep the prefix once more afterwards (list + delete: a write already
 * in flight can land between the first sweep and the row going).
 */
const FINAL_CALLS = 3;
/** `list` + `delete` of one R2 page. */
const R2_PAGE_CALLS = 2;

export type TenantDeleteErrorCode = "owner" | "confirm" | "invalid" | "stuck";

/** A refusal: tenant #1, a malformed id, or a typed subdomain that does not match. */
export class TenantDeleteError extends Error {
  constructor(readonly code: TenantDeleteErrorCode) {
    super(`tenant delete refused: ${code}`);
    this.name = "TenantDeleteError";
  }
}

export interface TenantDeleteStep {
  /** The tenant is gone: no row, no object, no `tenants` row. */
  done: boolean;
  /** D1 rows deleted by this step (table rows only). */
  rows: number;
  /** R2 objects deleted by this step. */
  objects: number;
}

type DeleteEnv = Pick<Env, "DB" | "CACHE">;

/** The calls a step may still make. */
class Budget {
  constructor(private left: number) {}
  has(n: number): boolean {
    return this.left >= n;
  }
  spend(): void {
    this.left--;
  }
}

const isConflict = (err: unknown): boolean =>
  err instanceof Error && /FOREIGN KEY/i.test(err.message);

/** The tables that still hold a row of the tenant: ONE query for all of them. */
async function nonEmptyTables(
  env: DeleteEnv,
  tenantId: string,
): Promise<string[]> {
  // Table names come from TENANT_DELETE_ORDER, never from a request.
  const probes = TENANT_DELETE_ORDER.map(
    (t) => `EXISTS(SELECT 1 FROM ${t} WHERE tenant_id = ?1) AS ${t}`,
  );
  const row = await forTenant(env, tenantId)
    .prepare(`SELECT ${probes.join(", ")}`)
    .bind(tenantId)
    .first<Record<string, number>>();
  return TENANT_DELETE_ORDER.filter((t) => row?.[t]);
}

/** One bounded chunk of a table's rows for the tenant; the number deleted. */
async function deleteChunk(
  env: DeleteEnv,
  tenantId: string,
  table: string,
): Promise<number> {
  const sql = `DELETE FROM ${table} WHERE tenant_id = ?1 AND rowid IN (SELECT rowid FROM ${table} WHERE tenant_id = ?1 LIMIT ?2)`;
  const db =
    table === "tenant_admins" ? forPlatform(env) : forTenant(env, tenantId);
  const res = await db.prepare(sql).bind(tenantId, TENANT_DELETE_ROWS).run();
  return res.meta.changes ?? 0;
}

/** Deletes the rows of the non-empty tables while the budget lasts; false when it ran out first. */
async function deleteRows(
  env: DeleteEnv,
  tenantId: string,
  budget: Budget,
  step: TenantDeleteStep,
): Promise<boolean> {
  budget.spend();
  for (const table of await nonEmptyTables(env, tenantId)) {
    for (;;) {
      if (!budget.has(1 + FINAL_CALLS)) return false;
      budget.spend();
      const n = await deleteChunk(env, tenantId, table);
      step.rows += n;
      if (n < TENANT_DELETE_ROWS) break;
    }
  }
  return true;
}

/** Empties the tenant's R2 prefix while the budget lasts; false when it ran out first. */
async function deleteObjects(
  env: DeleteEnv,
  tenantId: string,
  budget: Budget,
  step: TenantDeleteStep,
  reserve: number = FINAL_CALLS,
): Promise<boolean> {
  const prefix = tenantPrefix(tenantId);
  for (;;) {
    if (!budget.has(R2_PAGE_CALLS + reserve)) return false;
    budget.spend();
    // No cursor: deleted keys are gone, so the next list starts at the first one left.
    const page = await env.CACHE.list({ prefix, limit: R2_DELETE_MAX });
    if (page.objects.length === 0) return true;
    budget.spend();
    await env.CACHE.delete(page.objects.map((o) => o.key));
    step.objects += page.objects.length;
    if (!page.truncated) return true;
  }
}

/** The `tenants` row; false while a row of some table still names it. */
async function deleteTenantRow(
  env: DeleteEnv,
  tenantId: string,
): Promise<boolean> {
  try {
    await forPlatform(env)
      .prepare("DELETE FROM tenants WHERE id = ?1")
      .bind(tenantId)
      .run();
    return true;
  } catch (err) {
    if (isConflict(err)) return false;
    throw err;
  }
}

/**
 * One step of deleting `tenantId`. `confirm` is what the owner typed: it must
 * equal the tenant's subdomain (read here, not trusted from the form). Throws
 * `TenantDeleteError` for tenant #1, a malformed id or a wrong confirmation,
 * before anything is deleted. A tenant that no longer exists is `done`.
 */
export async function deleteTenantStep(
  env: DeleteEnv,
  tenantId: string,
  confirm: string,
  options: { maxCalls?: number } = {},
): Promise<TenantDeleteStep> {
  if (tenantId === TENANT_1_ID) throw new TenantDeleteError("owner");
  try {
    tenantPrefix(tenantId);
  } catch {
    throw new TenantDeleteError("invalid");
  }
  const budget = new Budget(options.maxCalls ?? TENANT_DELETE_STEP_CALLS);
  const step: TenantDeleteStep = { done: false, rows: 0, objects: 0 };
  budget.spend();
  const row = await forPlatform(env)
    .prepare("SELECT subdomain FROM tenants WHERE id = ?1")
    .bind(tenantId)
    .first<{ subdomain: string }>();
  // Gone already: only a late R2 write (an orphan prefix) can be left to sweep.
  if (!row) {
    step.done = await deleteObjects(env, tenantId, budget, step, 0);
    return step;
  }
  if (confirm.trim() !== row.subdomain) throw new TenantDeleteError("confirm");

  if (!(await deleteRows(env, tenantId, budget, step))) return step;
  if (!(await deleteObjects(env, tenantId, budget, step))) return step;
  if (!(await deleteTenantRow(env, tenantId))) {
    // Nothing deleted and the row still held: something this code does not
    // know references the tenant. Say so instead of looping forever.
    if (step.rows === 0 && step.objects === 0)
      throw new TenantDeleteError("stuck");
    return step;
  }
  step.done = await deleteObjects(env, tenantId, budget, step, 0);
  return step;
}
