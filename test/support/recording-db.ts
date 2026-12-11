/**
 * An env whose DB records every bound statement (`prepare(sql).bind(...)`):
 * for query-count goldens and EXPLAIN QUERY PLAN checks.
 */
export type Seen = { sql: string; binds: unknown[] };

export function recordingEnv(base: Env) {
  const seen: Seen[] = [];
  const DB = new Proxy(base.DB, {
    get(t, p) {
      const v = (t as never)[p];
      if (p !== "prepare")
        return typeof v === "function"
          ? (v as (...a: unknown[]) => unknown).bind(t)
          : v;
      return (sql: string) => {
        const st = (v as (s: string) => D1PreparedStatement).call(t, sql);
        return new Proxy(st, {
          get(tt, pp) {
            const f = (tt as never)[pp];
            if (pp !== "bind")
              return (f as (...a: unknown[]) => unknown).bind(tt);
            return (...a: unknown[]) => {
              seen.push({ sql, binds: a });
              return (f as (...x: unknown[]) => unknown).apply(tt, a);
            };
          },
        });
      };
    },
  });
  return { e: { ...base, DB } as Env, seen };
}
