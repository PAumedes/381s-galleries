/**
 * Wraps a real (miniflare) R2 bucket and logs every call that names a key:
 * `get|head|put|delete|list` with the keys / list options. The calls still go
 * through, so the code under test behaves as usual. `named` / `calls` hold every
 * key named by any call (a list names its prefix), for "no key outside the
 * tenant's prefix" assertions.
 */
export function recordR2(bucket: R2Bucket) {
  const log: string[] = [];
  const named: string[] = [];
  const calls: { op: string; key: string }[] = [];
  const OPS = new Set(["get", "head", "put", "delete", "list"]);
  const proxy = new Proxy(bucket, {
    get(target, prop) {
      const value = (target as never)[prop];
      if (typeof value !== "function") return value;
      const fn = value as (...a: unknown[]) => unknown;
      if (typeof prop !== "string" || !OPS.has(prop)) return fn.bind(target);
      return async (...args: unknown[]) => {
        const first = args[0];
        if (prop === "list") {
          const o = { ...(first as Record<string, unknown> | undefined) };
          if (o.cursor !== undefined) o.cursor = "<cursor>";
          log.push(`list ${JSON.stringify(o)}`);
          const prefix = (first as { prefix?: string } | undefined)?.prefix;
          named.push(prefix ?? "");
          calls.push({ op: "list", key: prefix ?? "" });
        } else {
          const ks = Array.isArray(first) ? (first as string[]) : [first];
          log.push(`${prop} ${ks.join(",")}`);
          named.push(...(ks as string[]));
          for (const k of ks as string[]) calls.push({ op: prop, key: k });
        }
        return fn.apply(target, args);
      };
    },
  });
  return {
    bucket: proxy,
    log,
    named,
    calls,
    reset: () => {
      log.length = 0;
      named.length = 0;
      calls.length = 0;
    },
  };
}
