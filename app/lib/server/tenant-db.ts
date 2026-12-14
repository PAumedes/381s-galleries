import { getDb } from "../../db";

/**
 * The ONLY allowed entry to the database (T7.1). A test
 * (test/scripts/direct-db-architecture.test.mjs) fails on any `env.DB` or
 * `getDb(` outside this file and `app/db/index.ts`; the allow-list of other
 * files is empty (T7.2z).
 *
 * Every statement prepared here (also the ones drizzle builds through `db`) is
 * checked by `tenantScopeViolation` when the SQL guard is on (tests turn it on
 * for every file: test/support/tenant-sql-guard-setup.ts): a statement that
 * touches a tenant table without naming `tenant_id` throws before it reaches
 * D1. Production leaves the guard off (no parsing on the request path); the
 * isolation itself rests on the explicit predicates, the composite FKs and the
 * NOT NULL `tenant_id` (migration 0031).
 */
export interface TenantDb {
  readonly tenantId: string;
  /** Drizzle client. */
  readonly db: ReturnType<typeof getDb>;
  prepare(query: string): D1PreparedStatement;
  batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]>;
}

/** Every table that carries `tenant_id` (the schema guard test keeps this list honest). */
const TENANT_TABLES = new Set([
  "clients",
  "galleries",
  "delivery_rounds",
  "photos",
  "visitors",
  "photo_versions",
  "favorites",
  "photo_approvals",
  "downloads",
  "gallery_views",
  "rate_limits",
  "settings",
  "ignored_folders",
]);
const TABLE_REF = /\b(?:from|join|into|update)\s+["`]?([a-z_]+)["`]?/gi;
/** A predicate, not a selected column: `tenant_id = ?`, `"t"."tenant_id" IN (...)`, `tenant_id IS ...`. */
const TENANT_PREDICATE = /\btenant_id["`]?\s*(?:=|in\b|is\b)/i;
const INSERT = /^\s*(?:insert|replace)\b/i;

/**
 * Why `sql` is not allowed through a tenant wrapper, or null when it is.
 * `platformTables` set (even empty) = the platform wrapper: only the platform
 * tables (`tenants`, `tenant_admins`, not tenant data) plus the tables named
 * there; undefined = a tenant wrapper: a tenant table needs the tenant filter
 * (a predicate for select/update/delete, the column for an insert).
 */
export function tenantScopeViolation(
  sql: string,
  platformTables?: readonly string[],
): string | null {
  const touched = [...sql.matchAll(TABLE_REF)]
    .map((m) => m[1]!.toLowerCase())
    .filter((t) => TENANT_TABLES.has(t));
  if (touched.length === 0) return null;
  if (platformTables) {
    // Allowed tenant tables are READ-only (a select), never written.
    const other = /^\s*(?:with|select)\b/i.test(sql)
      ? touched.filter((t) => !platformTables.includes(t))
      : touched;
    return other.length
      ? `platform statement touches tenant data (${[...new Set(other)].join(", ")}): ${sql.slice(0, 120)}`
      : null;
  }
  const ok = INSERT.test(sql)
    ? /\btenant_id\b/i.test(sql)
    : TENANT_PREDICATE.test(sql);
  return ok
    ? null
    : `tenant scope: statement on ${[...new Set(touched)].join(", ")} does not name tenant_id: ${sql.slice(0, 120)}`;
}

let sqlGuard = false;
/** Turn the statement guard on (tests) or off. Off by default. */
export function enableTenantSqlGuard(on = true): void {
  sqlGuard = on;
}

/** `env.DB` whose `prepare` refuses what `tenantScopeViolation` rejects. */
function guardedBinding(
  binding: D1Database,
  platformTables?: readonly string[],
): D1Database {
  return new Proxy(binding, {
    get(target, prop) {
      const value = (target as never)[prop];
      if (prop === "prepare")
        return (query: string) => {
          const why = tenantScopeViolation(query, platformTables);
          if (why) throw new Error(why);
          return target.prepare(query);
        };
      return typeof value === "function"
        ? (value as (...a: unknown[]) => unknown).bind(target)
        : value;
    },
  });
}

function wrap(
  env: Pick<Env, "DB">,
  tenantId: string,
  platformTables?: readonly string[],
): TenantDb {
  const scoped = sqlGuard
    ? ({ ...env, DB: guardedBinding(env.DB, platformTables) } as Env)
    : (env as Env);
  return {
    tenantId,
    db: getDb(scoped),
    prepare: (query) => scoped.DB.prepare(query),
    batch: (statements) => scoped.DB.batch(statements),
  };
}

export function forTenant(env: Pick<Env, "DB">, tenantId: string): TenantDb {
  if (typeof tenantId !== "string" || tenantId.trim() === "")
    throw new Error("forTenant needs a tenant id");
  return wrap(env, tenantId);
}

export interface PlatformOptions {
  /**
   * Tenant tables this caller may read WITHOUT a tenant filter, by name. Each
   * use is a documented exception (e.g. the orphan sweep asks which tenant
   * owns a photo id: `orphan-sweep.ts`).
   */
  crossTenantRead?: readonly string[];
}

/**
 * For the `tenants` / `tenant_admins` tables, which are not tenant data and are
 * read BEFORE a tenant is known (Host lookup), and for the few platform-level
 * lookups that must see every tenant (`options.crossTenantRead`). Same
 * wrappers; the tenant id is the literal "platform".
 */
export function forPlatform(
  env: Pick<Env, "DB">,
  options: PlatformOptions = {},
): TenantDb {
  return wrap(env, "platform", options.crossTenantRead ?? []);
}

/**
 * Platform level, no table: wraps `env.DB` so `onPrepare` sees every statement
 * of one invocation (the D1 query meter, d1-meter.ts). Not a tenant query.
 */
export function observePrepares(
  env: Env,
  onPrepare: (query: string) => void,
): Env {
  const DB = new Proxy(env.DB, {
    get(target, prop) {
      const value = (target as never)[prop];
      if (prop === "prepare")
        return (query: string) => {
          onPrepare(query);
          return target.prepare(query);
        };
      return typeof value === "function"
        ? (value as (...a: unknown[]) => unknown).bind(target)
        : value;
    },
  });
  return { ...env, DB } as Env;
}
