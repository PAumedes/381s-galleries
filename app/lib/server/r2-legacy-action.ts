import type { TFunction } from "../../i18n/t";
import {
  copyLegacyPage,
  deleteLegacyPage,
  parseLegacyTotals,
} from "./r2-legacy";
import type { LegacyTotals } from "./r2-legacy";
import { hasLegacyKeys } from "./r2-keys";
import { parseFormCursor } from "./r2-walk";

/** What the browser gets back: numbers only, never a key. */
export interface LegacyState {
  phase: "copy" | "delete";
  totals: LegacyTotals;
  /** Where the next request continues; null = finished. */
  cursor: string | null;
  done: boolean;
}

export interface LegacyActionResult {
  intent: "r2Copy" | "r2DeleteLegacy";
  ok: boolean;
  error?: string;
  legacy?: LegacyState;
}

function isLegacyTenant(tenantId: string): boolean {
  try {
    return hasLegacyKeys(tenantId);
  } catch {
    return false;
  }
}

/**
 * Admin intents 'r2Copy' and 'r2DeleteLegacy' (setup page, tenant #1 only): one
 * bounded page per call, continued with the posted cursor (see `r2-legacy.ts`).
 * The delete step needs `confirm=1`. A failure answers with a generic message
 * and the progress to retry from; nothing about the bucket leaves the server.
 */
export async function legacyIntent(
  env: Pick<Env, "DB" | "CACHE">,
  tenantId: string,
  intent: LegacyActionResult["intent"],
  form: FormData,
  t: TFunction,
): Promise<LegacyActionResult> {
  const phase = intent === "r2Copy" ? "copy" : "delete";
  const fail = (error: string, legacy?: LegacyState): LegacyActionResult => ({
    intent,
    ok: false,
    error,
    legacy,
  });
  if (!isLegacyTenant(tenantId)) return fail(t("admin.msg.legacyOnly"));
  const cursor = parseFormCursor(form.get("cursor"));
  if (cursor === undefined) return fail(t("admin.msg.legacyFailed"));
  const totals = parseLegacyTotals(form.get("totals"));
  const resume: LegacyState = { phase, totals, cursor, done: false };
  if (phase === "delete" && form.get("confirm") !== "1")
    return fail(t("admin.msg.legacyConfirm"), resume);
  try {
    const step = phase === "copy" ? copyLegacyPage : deleteLegacyPage;
    const page = await step(env, tenantId, { cursor, totals });
    return {
      intent,
      ok: true,
      legacy: {
        phase,
        totals: page.totals,
        cursor: page.cursor,
        done: page.cursor === null,
      },
    };
  } catch (err) {
    console.error(
      "r2 legacy step failed",
      err instanceof Error ? err.name : "error",
    );
    return fail(t("admin.msg.legacyFailed"), resume);
  }
}
