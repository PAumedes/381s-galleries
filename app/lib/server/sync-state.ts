import { nowIso } from "../../db";
import { entriesPerDeleteCall, entryKeys } from "./r2-keys";
import { chunk } from "./sync-helpers";
import * as settings from "./settings";
import { forTenant } from "./tenant-db";
import { SETTINGS_KEYS } from "./settings";
import type { BatchItem, Op, SyncEnv, SyncRun } from "./sync-types";
import { D1_BATCH_MAX } from "./d1-limits";
import { SyncD1BudgetError } from "./sync-scan";

/** Sync bookkeeping: counted settings access, the run lock, R2 deletes and D1 batches. */
export const LOCK_KEY = SETTINGS_KEYS.syncLock;
export const TOKEN_KEY = SETTINGS_KEYS.driveChangesToken;
export const LOCK_MS = 5 * 60_000;
export const PENDING_DELETES_KEY = SETTINGS_KEYS.r2PendingDeletes;
export const LAST_ERROR_KEY = SETTINGS_KEYS.syncLastError;
// ids are 36 chars; keep the JSON value well under D1's 100 KB statement limit.
export const PENDING_DELETES_CAP = 2000;

// Op-counting wrappers: every settings read/write is one D1 subrequest, and
// every one names its tenant (T7.2d).
export async function getSetting(
  env: SyncEnv,
  tenantId: string,
  key: string,
  op: Op,
) {
  op();
  return settings.getTenantSetting(env, tenantId, key);
}

/** The sync token and the conflict note in one counted query (the token read every run already costs one). */
export async function getTokenAndConflicts(
  env: SyncEnv,
  tenantId: string,
  op: Op,
): Promise<{
  stored: string | undefined;
  conflictsPending: boolean;
  cappedPending: boolean;
}> {
  op();
  const rows = await settings.getTenantSettings(env, tenantId, [
    TOKEN_KEY,
    SETTINGS_KEYS.syncConflicts,
    SETTINGS_KEYS.syncCapped,
  ]);
  return {
    stored: rows.get(TOKEN_KEY),
    conflictsPending: rows.has(SETTINGS_KEYS.syncConflicts),
    cappedPending: rows.has(SETTINGS_KEYS.syncCapped),
  };
}

export async function putSetting(
  env: SyncEnv,
  tenantId: string,
  key: string,
  value: string,
  op: Op,
) {
  op();
  await settings.putTenantSetting(env, tenantId, key, value);
}

export async function dropSetting(
  env: SyncEnv,
  tenantId: string,
  key: string,
  op: Op,
) {
  op();
  await settings.deleteTenantSetting(env, tenantId, key);
}

/**
 * Deletes the known R2 keys of removed photos: ONE `delete(keys[])` call per
 * <=1000 keys (no list calls; each R2 call is a subrequest). The ids were
 * persisted in `r2_pending_deletes` in the same D1 batch that deleted their
 * rows, so a crash anywhere cannot orphan keys; ids that were cleaned are
 * removed from the list. Returns the ids still pending.
 */
export async function flushR2(
  env: SyncEnv,
  tenantId: string,
  op: Op,
  pending: string[],
): Promise<string[]> {
  // A bad tenant must fail before ANY R2 object is deleted.
  forTenant(env, tenantId);
  const ids = [...new Set(pending)];
  if (ids.length === 0) return [];
  const done = await deleteEntriesFromR2(env, tenantId, op, ids);
  if (done < ids.length) {
    const rest = ids.slice(done);
    await putSetting(
      env,
      tenantId,
      PENDING_DELETES_KEY,
      JSON.stringify(rest),
      op,
    );
    return rest;
  }
  await dropSetting(env, tenantId, PENDING_DELETES_KEY, op);
  return [];
}

/**
 * Deletes the variants of each entry (`<id>` or `<id>/v<N>`) of the tenant, in
 * calls of <=1000 keys, in order, never throwing: the keys under the tenant's
 * prefix and, for tenant #1, the legacy ones. Returns how many leading entries
 * are gone: all of them on success, else those before the failed call.
 */
export async function deleteEntriesFromR2(
  env: SyncEnv,
  tenantId: string,
  op: Op,
  ids: string[],
): Promise<number> {
  const perCall = entriesPerDeleteCall(tenantId);
  let done = 0;
  try {
    for (; done < ids.length; done += perCall) {
      op();
      await env.CACHE.delete(
        ids
          .slice(done, done + perCall)
          .flatMap((id) => entryKeys(tenantId, id)),
      );
    }
  } catch {
    console.error("sync: cache cleanup failed");
    return done;
  }
  return ids.length;
}

/**
 * Lock (expiry-based; only an expired lock can be taken over).
 * The one timestamp that is not a bare ISO value: `<iso>|<uuid>` (expiry + owner token).
 */
export const newLockValue = (now: Date) =>
  `${nowIso(new Date(now.getTime() + LOCK_MS))}|${crypto.randomUUID()}`;

export async function acquireLock(
  env: SyncEnv,
  tenantId: string,
  lockValue: string,
  now: Date,
): Promise<boolean> {
  const got = await forTenant(env, tenantId)
    .prepare(
      "INSERT INTO settings (tenant_id, key, value) VALUES (?1, ?2, ?3) ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value WHERE settings.value < ?4",
    )
    .bind(tenantId, LOCK_KEY, lockValue, nowIso(now))
    .run();
  return Boolean(got.meta.changes);
}

/** Releases only our own lock (the value carries the owner token). */
export async function releaseLock(
  env: SyncEnv,
  tenantId: string,
  lockValue: string,
): Promise<void> {
  await forTenant(env, tenantId)
    .prepare(
      "DELETE FROM settings WHERE tenant_id = ?1 AND key = ?2 AND value = ?3",
    )
    .bind(tenantId, LOCK_KEY, lockValue)
    .run();
}

export async function flushBatches(
  { db, op, d1 }: SyncRun,
  stmts: BatchItem[],
): Promise<void> {
  if (stmts.length === 0) return;
  for (const part of chunk(stmts, D1_BATCH_MAX)) {
    // Every statement of a batch is a D1 query of the invocation.
    if (d1 && d1.used() + part.length > d1.budget)
      throw new SyncD1BudgetError();
    op();
    await db.batch(part as [BatchItem, ...BatchItem[]]);
  }
}

/**
 * "Read everything again at the next sync": forgets the changes token AND marks
 * the reset, so a sync running right now cannot put a token back. Call it AFTER
 * writing the change it is for. One batch, 2 queries.
 */
export async function resetChangesToken(
  env: Pick<Env, "DB">,
  tenantId: string,
): Promise<void> {
  const tdb = forTenant(env, tenantId);
  await tdb.batch([
    tdb
      .prepare("DELETE FROM settings WHERE tenant_id = ?1 AND key = ?2")
      .bind(tenantId, TOKEN_KEY),
    tdb
      .prepare(
        "INSERT INTO settings (tenant_id, key, value) VALUES (?1, ?2, ?3) ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value",
      )
      .bind(tenantId, SETTINGS_KEYS.syncReset, crypto.randomUUID()),
  ]);
}

/**
 * What a run needs before it reads anything the owner can change (root,
 * galleries, tombstones): the pending R2 deletes and the reset mark, in ONE
 * counted query.
 */
export async function getPendingAndResetMark(
  env: SyncEnv,
  tenantId: string,
  op: Op,
): Promise<{ pending: string | undefined; resetMark: string | undefined }> {
  op();
  const rows = await settings.getTenantSettings(env, tenantId, [
    PENDING_DELETES_KEY,
    SETTINGS_KEYS.syncReset,
  ]);
  return {
    pending: rows.get(PENDING_DELETES_KEY),
    resetMark: rows.get(SETTINGS_KEYS.syncReset),
  };
}

/** Stores the run's changes token unless a reset happened since `resetMark` was read (one statement, so nothing can slip between). */
export async function storeTokenUnlessReset(
  env: SyncEnv,
  tenantId: string,
  token: string,
  resetMark: string | undefined,
  op: Op,
): Promise<void> {
  op();
  await forTenant(env, tenantId)
    .prepare(
      'INSERT INTO "settings" (tenant_id, key, value) SELECT ?1, ?2, ?3 WHERE (SELECT value FROM settings WHERE tenant_id = ?1 AND key = ?4) IS ?5 ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value',
    )
    .bind(
      tenantId,
      TOKEN_KEY,
      token,
      SETTINGS_KEYS.syncReset,
      resetMark ?? null,
    )
    .run();
}
