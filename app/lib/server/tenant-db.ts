import { getDb } from "../../db";
import { tenantScopeViolation } from "./tenant-sql-guard";

/**
 * The ONLY allowed entry to the database (T7.1). A test
 * (test/scripts/direct-db-architecture.test.mjs) fails on any `env.DB` or
 * `getDb(` outside this file and `app/db/index.ts`; the allow-list of other
 * files is empty (T7.2z).
 *
 * Every statement prepared here (also the ones drizzle builds through `db`) is
 * checked by `tenantScopeViolation` (tenant-sql-guard.ts) when the SQL guard is
 * on. That is a TEST-TIME aid (tests turn it on for every file:
 * test/support/tenant-sql-guard-setup.ts); production leaves it off (no parsing
 * on the request path) and its isolation rests on the hand-written explicit
 * `tenant_id` predicates, the composite FKs and the NOT NULL `tenant_id`
 * (migration 0031).
 */
export interface TenantDb {
  readonly tenantId: string;
  /** Drizzle client. */
  readonly db: ReturnType<typeof getDb>;
  prepare(query: string): D1PreparedStatement;
  batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]>;
}

export { tenantScopeViolation };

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
   * use is a documented exception. None is left in the app since T7.3 (the
   * orphan sweep used it for the global photo lookup, which the tenant prefix
   * of R2 keys made unnecessary).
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
