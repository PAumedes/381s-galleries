import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * T7.1 architecture guard helpers. `forTenant(env, tenantId)` (tenant-db.ts) is
 * the only allowed entry to the database; every other direct use of `env.DB`
 * or `getDb(` is listed in direct-db-allowlist.json until T7.2 migrates it.
 */

/** The module that implements the entry and the one that builds the drizzle client. */
export const EXEMPT_FILES = ["app/db/index.ts", "app/lib/server/tenant-db.ts"];
export const SCANNED_DIRS = ["app", "workers"];

const USAGE =
  /\.DB\b|\bgetDb\s*\(|\[\s*["'`]DB["'`]\s*\]|\{[^{}]*\bDB\b[^{}]*\}\s*=\s*[\w$.]*env\b/g;

/** Drop comments (keeping newlines); not string-aware, which is fine for a guard. */
export function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/(^|[^:\\])\/\/[^\n]*/g, "$1");
}

export function countUsages(src) {
  return (stripComments(src).match(USAGE) ?? []).length;
}

function walk(dir, out) {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|mts|js|jsx|mjs)$/.test(name) && !/\.test\./.test(name))
      out.push(p);
  }
}

/** `{ "app/x.ts": 3, ... }` for every scanned file with at least one usage. */
export function scanDirectDb(root) {
  const files = [];
  for (const d of SCANNED_DIRS) {
    try {
      walk(join(root, d), files);
    } catch {
      // directory absent (synthetic roots in tests)
    }
  }
  const found = {};
  for (const f of files) {
    const rel = relative(root, f).split("\\").join("/");
    if (EXEMPT_FILES.includes(rel)) continue;
    const n = countUsages(readFileSync(f, "utf8"));
    if (n > 0) found[rel] = n;
  }
  return Object.fromEntries(Object.entries(found).sort());
}

/** Human-readable problems; empty when `found` matches `allowed` exactly. */
export function compareToAllowlist(found, allowed) {
  const problems = [];
  for (const [f, n] of Object.entries(found)) {
    if (!(f in allowed))
      problems.push(
        `NEW direct DB use in ${f} (${n}): use forTenant(env, tenantId)`,
      );
    else if (n > allowed[f])
      problems.push(
        `${f}: ${n} direct DB uses, allow-list says ${allowed[f]}: use forTenant`,
      );
    else if (n < allowed[f])
      problems.push(
        `${f}: ${n} direct DB uses, allow-list says ${allowed[f]}: lower the count (list is stale)`,
      );
  }
  for (const f of Object.keys(allowed))
    if (!(f in found))
      problems.push(
        `${f} is listed but has no direct DB use (or no longer exists): remove it from the allow-list`,
      );
  return problems;
}
