import { nowIso } from "../../db";
import { forTenant } from "./tenant-db";

type LimitEnv = Pick<Env, "DB">;

/** One named limit: row scope, hits allowed per window, window length. */
export type RateRule = {
  readonly scope: string;
  readonly max: number;
  readonly windowMs: number;
};

/**
 * The one fixed-window limiter, on the `rate_limits` table. Row key is
 * `<scope>:<key>` (scopes: `pin`, `visitor`, `anon`, `dl`...) inside the
 * tenant: the counter, the prune and the shared `unknown` / `noip` buckets are
 * all per tenant (T7.2g). Counts this hit atomically and returns whether it is still within `max` for the window.
 * Expired rows of the same scope and tenant are pruned opportunistically.
 */
async function rateLimit(
  env: LimitEnv,
  tenantId: string,
  scope: string,
  key: string,
  max: number,
  windowMs: number,
): Promise<boolean> {
  const db = forTenant(env, tenantId);
  const now = nowIso();
  const cutoff = nowIso(new Date(Date.now() - windowMs));
  // Prune with a cutoff of at least 10 minutes: some scopes (e.g. dlj:) use
  // per-key windows shorter than their siblings', and pruning with a short
  // window would reset other keys' live counters.
  const pruneCutoff = nowIso(
    new Date(Date.now() - Math.max(windowMs, 10 * 60 * 1000)),
  );
  if (Math.random() < 0.01) {
    await db
      .prepare(
        "DELETE FROM rate_limits WHERE tenant_id = ?3 AND key LIKE ?1 AND window_start <= ?2",
      )
      .bind(`${scope}:%`, pruneCutoff, tenantId)
      .run();
  }
  // ON CONFLICT names the (tenant_id, key) primary key. Until T7.2z drops the
  // temporary UNIQUE `rate_limits_key_idx` (key only), a key already used by
  // ANOTHER tenant would still fail that index: that state has one tenant.
  const row = await db
    .prepare(
      `INSERT INTO rate_limits (tenant_id, key, count, window_start) VALUES (?4, ?1, 1, ?2)
     ON CONFLICT (tenant_id, key) DO UPDATE SET
       count = CASE WHEN window_start <= ?3 THEN 1 ELSE count + 1 END,
       window_start = CASE WHEN window_start <= ?3 THEN ?2 ELSE window_start END
     RETURNING count`,
    )
    .bind(`${scope}:${key}`, now, cutoff, tenantId)
    .first<{ count: number }>();
  return (row?.count ?? 1) <= max;
}

/** Forget a counter (e.g. after a successful PIN entry). */
export async function resetRateLimit(
  env: LimitEnv,
  tenantId: string,
  rule: RateRule,
  key: string,
): Promise<void> {
  await forTenant(env, tenantId)
    .prepare("DELETE FROM rate_limits WHERE tenant_id = ?2 AND key = ?1")
    .bind(`${rule.scope}:${key}`, tenantId)
    .run();
}

/**
 * Give back one hit (never below 0). Used to refund a gallery-wide attempt
 * that turned out to be a correct PIN, so only wrong guesses consume it.
 */
export async function refundRateLimit(
  env: LimitEnv,
  tenantId: string,
  rule: RateRule,
  key: string,
): Promise<void> {
  await forTenant(env, tenantId)
    .prepare(
      "UPDATE rate_limits SET count = count - 1 WHERE tenant_id = ?2 AND key = ?1 AND count > 0",
    )
    .bind(`${rule.scope}:${key}`, tenantId)
    .run();
}

/** Whole seconds (>= 1) until the counter's current window ends. */
async function retryAfterSeconds(
  env: LimitEnv,
  tenantId: string,
  scope: string,
  key: string,
  windowMs: number,
): Promise<number> {
  const row = await forTenant(env, tenantId)
    .prepare(
      "SELECT window_start FROM rate_limits WHERE tenant_id = ?2 AND key = ?1",
    )
    .bind(`${scope}:${key}`, tenantId)
    .first<{ window_start: string }>();
  const start = row ? Date.parse(row.window_start) : NaN;
  const left = Number.isNaN(start) ? windowMs : start + windowMs - Date.now();
  return Math.max(1, Math.ceil(left / 1000));
}

/**
 * Count one hit of `key` against `rule`; true while within `rule.max`.
 * `windowMs` overrides the rule's window for keys with their own lifetime
 * (e.g. a download token's TTL).
 */
export function hit(
  env: LimitEnv,
  tenantId: string,
  rule: RateRule,
  key: string,
  windowMs: number = rule.windowMs,
): Promise<boolean> {
  return rateLimit(env, tenantId, rule.scope, key, rule.max, windowMs);
}

/** `retryAfterSeconds` for a rule (same optional per-key window as `hit`). */
export function retryAfterFor(
  env: LimitEnv,
  tenantId: string,
  rule: RateRule,
  key: string,
  windowMs: number = rule.windowMs,
): Promise<number> {
  return retryAfterSeconds(env, tenantId, rule.scope, key, windowMs);
}
