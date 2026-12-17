import { runCronTick } from "./cron-tick";

export interface ScheduledHandlers {
  tick: () => Promise<unknown>;
}

/**
 * Scheduled handler body (T7.6): every trigger runs the same every-minute
 * tick (cron-tick.ts): change check, sync and warm for all tenants. The old
 * `*\/15` trigger, if a deployment still has it, just runs one more tick.
 */
export async function dispatchScheduled(
  _cron: string,
  env: Env,
  handlers?: ScheduledHandlers,
): Promise<void> {
  await (handlers ? handlers.tick() : runCronTick(env));
}
