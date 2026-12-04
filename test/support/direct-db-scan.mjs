import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

/**
 * T7.1 architecture guard helpers. `forTenant(env, tenantId)` (tenant-db.ts) is
 * the only allowed entry to the database; every other direct use of `env.DB`
 * or `getDb(` is listed in direct-db-allowlist.json until T7.2 migrates it.
 */

/** The module that implements the entry and the one that builds the drizzle client. */
export const EXEMPT_FILES = ["app/db/index.ts", "app/lib/server/tenant-db.ts"];
export const SCANNED_DIRS = ["app", "workers"];

/** Module paths that are the drizzle factory (`app/db`), however spelled. */
const DB_MODULE = /(^|\/)db(\/index)?$/;

/**
 * Counts direct database uses, on the TypeScript AST (strings and comments
 * cannot hide or fake a use): every `getDb` identifier outside an import
 * specifier (calls, aliases, `const g = getDb`), every import of `getDb`
 * (also aliased) or a namespace/default import from app/db, every `.DB`
 * property access, `["DB"]` element access and `DB` binding (destructuring,
 * parameters).
 */
export function countUsages(src, fileName = "x.ts") {
  const kind = fileName.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(
    fileName,
    src,
    ts.ScriptTarget.Latest,
    true,
    kind,
  );
  let n = 0;
  const visit = (node) => {
    if (ts.isImportDeclaration(node)) {
      const from = ts.isStringLiteral(node.moduleSpecifier)
        ? node.moduleSpecifier.text
        : "";
      const c = node.importClause;
      if (DB_MODULE.test(from) && c) {
        if (c.name) n++;
        const nb = c.namedBindings;
        if (nb && ts.isNamespaceImport(nb)) n++;
        if (nb && ts.isNamedImports(nb))
          for (const e of nb.elements)
            if ((e.propertyName ?? e.name).text === "getDb") n++;
      }
      return; // import specifiers are never counted as identifiers
    }
    if (ts.isIdentifier(node) && node.text === "getDb") n++;
    else if (ts.isPropertyAccessExpression(node) && node.name.text === "DB")
      n++;
    else if (
      ts.isElementAccessExpression(node) &&
      ts.isStringLiteralLike(node.argumentExpression) &&
      node.argumentExpression.text === "DB"
    )
      n++;
    else if (ts.isBindingElement(node)) {
      const names = [node.propertyName, node.name].filter(Boolean);
      if (
        names.some(
          (x) =>
            (ts.isIdentifier(x) || ts.isStringLiteral(x)) && x.text === "DB",
        )
      )
        n++;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return n;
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
    const n = countUsages(readFileSync(f, "utf8"), f);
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
