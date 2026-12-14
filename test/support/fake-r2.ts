import { TENANT_1_ID } from "../../app/lib/constants";

/** Test doubles for the R2 cache bucket (orphan sweep tests). */
export const VARIANTS = ["thumb", "view-sm", "view-lg"];
export const uuid = (n: number) =>
  `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

/** The prefix of tenant #1's keys since T7.3 (what a fake bucket's keys carry by default). */
export const T1_PREFIX = `t/${TENANT_1_ID}/`;

/**
 * An in-memory bucket with real list semantics (sorted, prefix, cursor, limit)
 * to test 5000+ keys cheaply. Its keys are `<keyPrefix><uuid>/<variant>`,
 * under tenant #1's prefix by default; pass "" for legacy (unprefixed) keys.
 */
export function fakeBucket(
  n: number,
  uploaded = new Date(0),
  keyPrefix = T1_PREFIX,
) {
  const all = Array.from(
    { length: n },
    (_, i) => `${keyPrefix}${uuid(Math.floor(i / 3))}/${VARIANTS[i % 3]}`,
  ).sort();
  const live = new Set(all);
  const calls = { list: 0, delete: 0 };
  const bucket = {
    list: async (
      o: { cursor?: string; limit?: number; prefix?: string } = {},
    ) => {
      calls.list++;
      const sorted = [...live]
        .filter((k) => k.startsWith(o.prefix ?? ""))
        .sort();
      const start = o.cursor ? sorted.findIndex((k) => k > o.cursor!) : 0;
      const slice =
        start < 0 ? [] : sorted.slice(start, start + (o.limit ?? 1000));
      const truncated = start >= 0 && start + slice.length < sorted.length;
      return {
        objects: slice.map((key) => ({ key, size: 10, uploaded })),
        truncated,
        cursor: truncated ? slice[slice.length - 1] : undefined,
      };
    },
    delete: async (k: string | string[]) => {
      calls.delete++;
      for (const key of Array.isArray(k) ? k : [k]) live.delete(key);
    },
  };
  return {
    bucket: bucket as unknown as Pick<R2Bucket, "list" | "delete">,
    live,
    calls,
  };
}
