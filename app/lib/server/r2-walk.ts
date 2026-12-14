/**
 * A bucket walk that lists several prefixes ("phases") one after the other, one
 * bounded R2 `list` per request. The cursor handed to the browser is
 * `<phase>:<R2 cursor>` (an empty R2 cursor = the start of that phase); `null`
 * = start of phase 0 when sent, the whole walk is done when returned. Used by
 * the orphan sweep and the legacy copy / delete steps.
 */

/** Longest R2 cursor accepted back from a form (R2 cursors are short opaque strings). */
export const WALK_CURSOR_MAX = 1024;

export interface WalkPosition {
  phase: number;
  /** R2 cursor inside the phase; undefined = its start. */
  cursor?: string;
}

/** Parses a cursor this module handed out; anything else throws (nothing is listed or deleted). */
export function parseWalkCursor(
  raw: string | null,
  phases: number,
): WalkPosition {
  if (raw === null || raw === "") return { phase: 0 };
  const m = /^(0|[1-9][0-9]?):(.*)$/s.exec(raw);
  // eslint-disable-next-line no-control-regex
  if (!m || raw.length > WALK_CURSOR_MAX || /[\u0000-\u001f]/.test(raw))
    throw new Error("walk: bad cursor");
  const phase = Number(m[1]);
  if (phase >= phases) throw new Error("walk: bad cursor");
  return m[2] ? { phase, cursor: m[2] } : { phase };
}

/** Where the request after `at` continues; null = every phase was walked. */
export function nextWalkCursor(
  at: WalkPosition,
  phases: number,
  listed: Pick<R2Objects, "truncated"> & { cursor?: string },
): string | null {
  if (listed.truncated) {
    // An incomplete listing must never read as "walked", and a cursor that
    // does not advance would loop forever.
    if (!listed.cursor || listed.cursor === at.cursor)
      throw new Error("walk: listing did not advance");
    return `${at.phase}:${listed.cursor}`;
  }
  return at.phase + 1 < phases ? `${at.phase + 1}:` : null;
}

/** Counters posted back by a form: never trusted, each field a safe non-negative integer or 0. */
export function parseCounters<T extends object>(raw: unknown, empty: T): T {
  let v: unknown = null;
  try {
    v = typeof raw === "string" ? JSON.parse(raw) : null;
  } catch {
    /* start from zero */
  }
  const out = { ...empty };
  if (typeof v !== "object" || v === null) return out;
  for (const k of Object.keys(out) as (keyof T)[]) {
    const n = (v as Record<string, unknown>)[k as string];
    if (typeof n === "number" && Number.isSafeInteger(n) && n >= 0)
      out[k] = n as T[keyof T];
  }
  return out;
}

/** Cursor posted back by a form: null = start; undefined = not acceptable (too long or control characters). */
export function parseFormCursor(raw: unknown): string | null | undefined {
  if (raw === null || raw === undefined || raw === "") return null;
  if (typeof raw !== "string" || raw.length > WALK_CURSOR_MAX) return undefined;
  // eslint-disable-next-line no-control-regex
  return /[\u0000-\u001f]/.test(raw) ? undefined : raw;
}
