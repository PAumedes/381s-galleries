import { getDb } from "../../db";

/**
 * The ONLY allowed entry to the database (T7.1). A test
 * (test/scripts/direct-db-architecture.test.mjs) fails on any `env.DB` or
 * `getDb(` outside this file, `app/db/index.ts` and the checked-in allow-list
 * of call sites still to migrate (T7.2).
 *
 * `tenantId` is carried for the day the wrappers enforce `tenant_id` filters
 * (T7.2); for now they delegate 1:1, so query counts and budgets are unchanged.
 */
export interface TenantDb {
  readonly tenantId: string;
  /** Drizzle client. */
  readonly db: ReturnType<typeof getDb>;
  prepare(query: string): D1PreparedStatement;
  batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]>;
}

function wrap(env: Pick<Env, "DB">, tenantId: string): TenantDb {
  return {
    tenantId,
    db: getDb(env as Env),
    prepare: (query) => env.DB.prepare(query),
    batch: (statements) => env.DB.batch(statements),
  };
}

export function forTenant(env: Pick<Env, "DB">, tenantId: string): TenantDb {
  if (typeof tenantId !== "string" || tenantId.trim() === "")
    throw new Error("forTenant needs a tenant id");
  return wrap(env, tenantId);
}

/**
 * For the `tenants` / `tenant_admins` tables only, which are not tenant data
 * and are read BEFORE a tenant is known (Host lookup). Same wrappers, tenant id
 * is the literal "platform".
 */
export function forPlatform(env: Pick<Env, "DB">): TenantDb {
  return wrap(env, "platform");
}
