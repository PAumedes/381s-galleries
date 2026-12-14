/**
 * TEST-TIME aid (T7.2z): checks that a statement run through a tenant wrapper
 * scopes every tenant table it touches. It tokenises the SQL (comments and
 * string literals removed, identifier quoting normalised), splits it into
 * SELECT blocks, and requires, for EVERY tenant-table reference, a top-level
 * AND-ed `tenant_id = <param>` predicate (alias aware; an equality with the
 * `tenant_id` of another already-scoped table of the same or an enclosing
 * block also counts, so a join or a correlated subquery inherits it). OR
 * groups, `tenant_id = tenant_id`, SET clauses and predicates of other tables
 * do not count. Anything it cannot read is REJECTED (conservative).
 *
 * It is NOT a proof and NOT production isolation: it only sees statements that
 * tests execute, and it checks that a predicate is present, not that the
 * parameter is the right tenant. Production isolation rests on the
 * hand-written predicates, the composite FKs and NOT NULL `tenant_id`.
 */

/** Every table that carries `tenant_id` (the schema guard test keeps this list honest). */
export const TENANT_TABLES: ReadonlySet<string> = new Set([
  "clients",
  "galleries",
  "delivery_rounds",
  "photos",
  "visitors",
  "photo_versions",
  "favorites",
  "photo_approvals",
  "downloads",
  "gallery_views",
  "rate_limits",
  "settings",
  "ignored_folders",
]);
/** Platform tables: not tenant data, `tenant_admins` has a tenant_id column but is read to find WHO may enter. */
const PLATFORM_TABLES = new Set(["tenants", "tenant_admins"]);
const WRITE_VERBS = new Set([
  "insert",
  "update",
  "delete",
  "replace",
  "drop",
  "create",
  "alter",
  "attach",
  "detach",
  "vacuum",
  "pragma",
  "reindex",
]);
const JOIN_WORDS = new Set([
  "join",
  "left",
  "right",
  "full",
  "inner",
  "cross",
  "natural",
  "outer",
]);
const FROM_END = new Set([
  "where",
  "group",
  "order",
  "limit",
  "having",
  "window",
  "returning",
]);
const PARAM = "?";
const LITERAL = "'s'";

// ---------------------------------------------------------------- tokenizer

function tokenize(sql: string): string[] | null {
  const out: string[] = [];
  let i = 0;
  const n = sql.length;
  const quoted = (close: string): string | null => {
    let s = "";
    i++;
    while (i < n) {
      if (sql[i] === close) {
        if (close !== "]" && sql[i + 1] === close) {
          s += close;
          i += 2;
          continue;
        }
        i++;
        return s;
      }
      s += sql[i++];
    }
    return null; // unterminated
  };
  while (i < n) {
    const c = sql[i]!;
    if (/\s/.test(c)) i++;
    else if (c === "-" && sql[i + 1] === "-") {
      while (i < n && sql[i] !== "\n") i++;
    } else if (c === "/" && sql[i + 1] === "*") {
      const end = sql.indexOf("*/", i + 2);
      if (end < 0) return null;
      i = end + 2;
    } else if (c === "'") {
      if (quoted("'") === null) return null;
      out.push(LITERAL);
    } else if (c === '"' || c === "`" || c === "[") {
      const id = quoted(c === "[" ? "]" : c);
      if (id === null) return null;
      out.push(id.toLowerCase());
    } else if (c === "?" || c === ":" || c === "@" || c === "$") {
      i++;
      while (i < n && /[\w$]/.test(sql[i]!)) i++;
      out.push(PARAM);
    } else if (/[A-Za-z_]/.test(c)) {
      let j = i;
      while (j < n && /[\w$]/.test(sql[j]!)) j++;
      out.push(sql.slice(i, j).toLowerCase());
      i = j;
    } else if (/\d/.test(c)) {
      let j = i;
      while (j < n && /[\w.]/.test(sql[j]!)) j++;
      out.push(LITERAL);
      i = j;
    } else {
      const two = sql.slice(i, i + 2);
      if (["<>", "!=", "<=", ">=", "==", "||", "<<", ">>"].includes(two)) {
        out.push(two);
        i += 2;
      } else {
        out.push(c);
        i++;
      }
    }
  }
  return out;
}

// ------------------------------------------------------------------- blocks

interface Block {
  /** Own tokens: nested SELECT blocks collapsed into one `<sub>` token. */
  toks: string[];
  /** Global token index of each own token (-1 for `<sub>`). */
  idx: number[];
  parent: Block | null;
  inst: Instance[];
}
interface Instance {
  table: string;
  alias: string;
  scoped: boolean;
  id: number;
}

function matchClose(t: string[], open: number): number {
  let d = 0;
  for (let i = open; i < t.length; i++) {
    if (t[i] === "(") d++;
    else if (t[i] === ")" && --d === 0) return i;
  }
  return -1;
}

/** Block ranges: the whole statement plus every SELECT (ends at its `)` or a set operator). */
function buildBlocks(T: string[]): Block[] {
  const ranges: { s: number; e: number }[] = [{ s: 0, e: T.length }];
  for (let i = 0; i < T.length; i++) {
    if (T[i] !== "select") continue;
    let d = 0;
    let e = T.length;
    for (let j = i + 1; j < T.length; j++) {
      const w = T[j]!;
      if (w === "(") d++;
      else if (w === ")") {
        if (d === 0) {
          e = j;
          break;
        }
        d--;
      } else if (
        d === 0 &&
        (w === "union" || w === "intersect" || w === "except")
      ) {
        e = j;
        break;
      }
    }
    ranges.push({ s: i, e });
  }
  const blocks: Block[] = [];
  const owner = new Map<number, Block>();
  for (const r of ranges) {
    const b: Block = { toks: [], idx: [], parent: null, inst: [] };
    blocks.push(b);
    owner.set(r.s, b);
  }
  // Parent = innermost enclosing range (ranges are in start order).
  ranges.forEach((r, k) => {
    let best = -1;
    for (let p = 0; p < k; p++)
      if (ranges[p]!.s <= r.s && r.e <= ranges[p]!.e) best = p;
    blocks[k]!.parent = best >= 0 ? blocks[best]! : null;
  });
  ranges.forEach((r, k) => {
    const b = blocks[k]!;
    let i = r.s;
    while (i < r.e) {
      const child = ranges.findIndex((c, ck) => ck > k && c.s === i);
      if (child >= 0 && blocks[child]!.parent === b) {
        b.toks.push("<sub>");
        b.idx.push(-1);
        i = ranges[child]!.e;
      } else {
        b.toks.push(T[i]!);
        b.idx.push(i);
        i++;
      }
    }
  });
  return blocks;
}

// ---------------------------------------------------------------- predicates

function splitAnd(t: string[]): string[][] | null {
  // null = a top-level OR: nothing in this expression may be relied upon.
  const parts: string[][] = [];
  let cur: string[] = [];
  let d = 0;
  let between = false;
  for (const w of t) {
    if (w === "(") d++;
    else if (w === ")") d--;
    if (d === 0 && w === "or") return null;
    if (d === 0 && w === "between") between = true;
    if (d === 0 && w === "and") {
      if (between) {
        between = false;
        cur.push(w);
        continue;
      }
      parts.push(cur);
      cur = [];
      continue;
    }
    cur.push(w);
  }
  parts.push(cur);
  return parts;
}

function conjuncts(t: string[]): string[][] {
  const parts = splitAnd(t);
  if (!parts) return [];
  const out: string[][] = [];
  for (const p of parts) {
    if (p[0] === "(" && matchClose(p, 0) === p.length - 1)
      out.push(...conjuncts(p.slice(1, -1)));
    else out.push(p);
  }
  return out;
}

const isIdent = (w: string | undefined): boolean =>
  !!w && /^[a-z_][\w$]*$/.test(w);

// ------------------------------------------------------------------ analysis

class Analysis {
  readonly violations: string[] = [];
  private nextId = 0;
  private readonly links: [Instance, Instance][] = []; // a scoped => b scoped
  private readonly instances: Instance[] = [];
  readonly consumed = new Set<number>();

  constructor(private readonly T: string[]) {}

  private add(b: Block, table: string, alias: string): Instance {
    const inst = { table, alias, scoped: false, id: this.nextId++ };
    b.inst.push(inst);
    this.instances.push(inst);
    return inst;
  }

  private find(b: Block | null, alias: string): Instance | null {
    for (let x = b; x; x = x.parent) {
      const hit = x.inst.find((i) => i.alias === alias);
      if (hit) return hit;
    }
    return null;
  }

  /** `tenant_id` / `q.tenant_id` -> instance, else null. */
  private col(b: Block, t: string[]): Instance | null | undefined {
    if (t.length === 3 && t[1] === "." && t[2] === "tenant_id")
      return this.find(b, t[0]!);
    if (t.length === 1 && t[0] === "tenant_id") {
      for (let x: Block | null = b; x; x = x.parent) {
        const c = x.inst.filter(
          (i) => TENANT_TABLES.has(i.table) || i.table === "tenant_admins",
        );
        if (c.length === 1) return c[0]!;
        if (c.length > 1) return null; // ambiguous
      }
      return null;
    }
    return undefined; // not a tenant_id column
  }

  private isValue(t: string[]): boolean {
    return t.length === 1 && (t[0] === PARAM || t[0] === LITERAL);
  }

  private apply(b: Block, c: string[], only: Instance | null) {
    let op: "=" | "in" | null = null;
    let k = -1;
    for (let i = 0; i < c.length; i++) {
      const w = c[i]!;
      if (w === "(") {
        i = matchClose(c, i);
        if (i < 0) return;
        continue;
      }
      if (w === "=" || w === "==" || w === "is" || w === "in") {
        op = w === "in" ? "in" : "=";
        k = i;
        break;
      }
    }
    if (!op) return;
    const L = c.slice(0, k);
    let R = c.slice(k + 1);
    if (op === "in") {
      // `tenant_id IN (?, ?)`: only parameters / literals.
      if (R[0] !== "(" || matchClose(R, 0) !== R.length - 1) return;
      const inner = R.slice(1, -1).filter((w) => w !== ",");
      if (!inner.length || inner.some((w) => w !== PARAM && w !== LITERAL))
        return;
      R = [PARAM];
    }
    const left = this.col(b, L);
    const right = this.col(b, R);
    const give = (i: Instance) => {
      if (only && only !== i) return;
      i.scoped = true;
    };
    if (left && this.isValue(R)) give(left);
    else if (right && this.isValue(L) && op === "=") give(right);
    else if (left && right && left !== right && op === "=") {
      if (only) {
        // preserved side -> joined side only
        if (right === only) this.links.push([left, right]);
        else if (left === only) this.links.push([right, left]);
      } else {
        this.links.push([left, right], [right, left]);
      }
    }
  }

  private reject(why: string) {
    this.violations.push(why);
  }

  private tableName(
    b: Block,
    k: number,
  ): { name: string; next: number } | null {
    // `[schema .] name` at b.toks[k]
    let name = b.toks[k]!;
    if (!isIdent(name)) return null;
    let next = k + 1;
    if (b.toks[next] === "." && isIdent(b.toks[next + 1])) {
      name = b.toks[next + 1]!;
      this.consumed.add(b.idx[next + 1]!);
      next += 2;
    }
    this.consumed.add(b.idx[k]!);
    return { name, next };
  }

  private analyseSelect(b: Block) {
    const from = this.depth0(b.toks, "from");
    if (from < 0) return;
    this.parseFrom(b, from);
    this.applyWhere(b);
  }

  private depth0(t: string[], word: string): number {
    for (let i = 0, d = 0; i < t.length; i++) {
      if (t[i] === "(") d++;
      else if (t[i] === ")") d--;
      else if (d === 0 && t[i] === word) return i;
    }
    return -1;
  }

  /** The FROM clause (also of UPDATE ... FROM): instances, ON predicates. */
  private parseFrom(b: Block, from: number) {
    const t = b.toks;
    let end = t.length;
    for (let i = from + 1, d = 0; i < t.length; i++) {
      if (t[i] === "(") d++;
      else if (t[i] === ")") d--;
      else if (d === 0 && FROM_END.has(t[i]!)) {
        end = i;
        break;
      }
    }
    const ons: { toks: string[]; only: Instance | null }[] = [];
    let i = from + 1;
    let joinKind: "inner" | "left" | "other" = "inner";
    while (i < end) {
      // --- table item
      let name: string;
      if (t[i] === "(") {
        const close = matchClose(t, i);
        if (close < 0 || close > end) return this.reject("unbalanced FROM");
        const inner = t.slice(i + 1, close);
        if (inner.length === 1 && inner[0] === "<sub>") name = "<sub>";
        else if (
          (inner.length === 1 && isIdent(inner[0])) ||
          (inner.length === 3 && inner[1] === "." && isIdent(inner[2]))
        ) {
          name = inner[inner.length - 1]!;
          for (let q = i + 1; q < close; q++) this.consumed.add(b.idx[q]!);
        } else {
          if (inner.some((w) => TENANT_TABLES.has(w)))
            this.reject("unparsed parenthesised FROM item");
          name = "<sub>";
        }
        i = close + 1;
      } else {
        const tn = this.tableName(b, i);
        if (!tn) return this.reject(`unreadable FROM item "${t[i]}"`);
        name = tn.name;
        i = tn.next;
      }
      let alias = name;
      if (t[i] === "as") i++;
      if (
        i < end &&
        isIdent(t[i]) &&
        !JOIN_WORDS.has(t[i]!) &&
        t[i] !== "on" &&
        t[i] !== "using"
      ) {
        alias = t[i]!;
        i++;
      }
      const inst =
        TENANT_TABLES.has(name) || name === "tenant_admins"
          ? this.add(b, name, alias)
          : null;
      if (!inst && name !== "<sub>") this.add(b, name, alias); // non-tenant name still hides aliases
      // --- ON / USING
      if (t[i] === "on") {
        let j = i + 1;
        let d = 0;
        for (; j < end; j++) {
          if (t[j] === "(") d++;
          else if (t[j] === ")") d--;
          else if (d === 0 && (JOIN_WORDS.has(t[j]!) || t[j] === ",")) break;
        }
        const onTarget = b.inst[b.inst.length - 1] ?? null;
        if (joinKind === "inner")
          ons.push({ toks: t.slice(i + 1, j), only: null });
        else if (joinKind === "left")
          ons.push({ toks: t.slice(i + 1, j), only: onTarget });
        i = j;
      } else if (t[i] === "using") {
        const close = matchClose(t, i + 1);
        i = close < 0 ? end : close + 1;
      }
      // --- separator
      if (i >= end) break;
      if (t[i] === ",") {
        joinKind = "inner";
        i++;
        continue;
      }
      let kind: "inner" | "left" | "other" = "inner";
      while (i < end && JOIN_WORDS.has(t[i]!)) {
        if (t[i] === "left") kind = "left";
        else if (t[i] === "right" || t[i] === "full") kind = "other";
        const wasJoin = t[i] === "join";
        i++;
        if (wasJoin) break;
      }
      joinKind = kind;
    }
    for (const on of ons)
      for (const c of conjuncts(on.toks)) this.apply(b, c, on.only);
  }

  /** The depth-0 WHERE conjuncts of the block. */
  private applyWhere(b: Block) {
    const t = b.toks;
    const wi = this.depth0(t, "where");
    if (wi < 0) return;
    let we = t.length;
    for (let q = wi + 1, d = 0; q < t.length; q++) {
      if (t[q] === "(") d++;
      else if (t[q] === ")") d--;
      else if (
        d === 0 &&
        ["group", "order", "limit", "having", "window", "returning"].includes(
          t[q]!,
        )
      ) {
        we = q;
        break;
      }
    }
    for (const c of conjuncts(t.slice(wi + 1, we))) this.apply(b, c, null);
  }

  private analyseRoot(b: Block) {
    const t = b.toks;
    const v = t.findIndex((w) =>
      ["insert", "replace", "update", "delete"].includes(w),
    );
    if (v < 0) return;
    const verb = t[v]!;
    let i = v + 1;
    if (verb === "insert" || verb === "replace") {
      if (t[i] === "or") i += 2;
      if (t[i] !== "into") return this.reject("unreadable INSERT");
      i++;
    } else if (verb === "update") {
      if (t[i] === "or") i += 2;
    } else {
      if (t[i] !== "from") return this.reject("unreadable DELETE");
      i++;
    }
    const tn = this.tableName(b, i);
    if (!tn) return this.reject(`unreadable ${verb} target`);
    i = tn.next;
    const tenant = TENANT_TABLES.has(tn.name);
    if (verb === "insert" || verb === "replace") {
      if (!tenant) return;
      if (t[i] !== "(")
        return this.reject(`INSERT INTO ${tn.name} without a column list`);
      const close = matchClose(t, i);
      if (!t.slice(i + 1, close).includes("tenant_id"))
        this.reject(`INSERT INTO ${tn.name} does not name tenant_id`);
      const oc = t.indexOf("conflict");
      if (oc >= 0 && t[oc - 1] === "on" && t[oc + 1] === "(") {
        const c2 = matchClose(t, oc + 1);
        if (!t.slice(oc + 2, c2).includes("tenant_id"))
          this.reject(`ON CONFLICT target of ${tn.name} omits tenant_id`);
      }
      return;
    }
    let alias = tn.name;
    if (t[i] === "as") i++;
    if (
      isIdent(t[i]) &&
      t[i] !== "set" &&
      t[i] !== "where" &&
      t[i] !== "indexed" &&
      t[i] !== "not"
    ) {
      alias = t[i]!;
    }
    if (!tenant) return;
    this.add(b, tn.name, alias);
    const from = verb === "update" ? this.depth0(t, "from") : -1;
    if (from >= 0) this.parseFrom(b, from);
    this.applyWhere(b);
  }

  run(blocks: Block[]) {
    const T = this.T;
    for (let i = 0, d = 0; i < T.length; i++) {
      if (T[i] === "(") d++;
      else if (T[i] === ")") d--;
      else if (T[i] === ";" && d === 0 && i < T.length - 1)
        this.reject("more than one statement");
    }
    for (const b of blocks) {
      if (b.toks[0] === "select") this.analyseSelect(b);
      else this.analyseRoot(b);
    }
    // propagate scope along equalities
    for (let changed = true; changed;) {
      changed = false;
      for (const [a, b] of this.links)
        if (a.scoped && !b.scoped) {
          b.scoped = true;
          changed = true;
        }
    }
    for (const inst of this.instances)
      if (TENANT_TABLES.has(inst.table) && !inst.scoped)
        this.reject(
          `${inst.table} (as ${inst.alias}) has no tenant_id predicate`,
        );
    // any other mention of a tenant table the parser did not take as a reference
    T.forEach((w, i) => {
      if (
        TENANT_TABLES.has(w) &&
        !this.consumed.has(i) &&
        T[i + 1] !== "." &&
        T[i - 1] !== "." &&
        T[i - 1] !== "as" // an alias such as `COUNT(*) AS photos`
      )
        this.reject(`unrecognised reference to ${w}`);
    });
  }
}

/**
 * Why `sql` is not allowed through a tenant wrapper, or null when it is.
 * `platformTables` given (even empty) = the platform wrapper: a plain SELECT
 * that mentions no tenant table other than the listed ones (read-only).
 */
export function tenantScopeViolation(
  sql: string,
  platformTables?: readonly string[],
): string | null {
  const T = tokenize(sql);
  const head = sql.slice(0, 120).replace(/\s+/g, " ");
  if (!T) return `tenant scope: unreadable SQL: ${head}`;
  if (platformTables) {
    const first = T[0];
    const write = T.find((w) => WRITE_VERBS.has(w));
    const other = T.filter(
      (w) => TENANT_TABLES.has(w) && !platformTables.includes(w),
    );
    const touches = T.some((w) => TENANT_TABLES.has(w));
    if (touches && ((first !== "select" && first !== "with") || write))
      return `platform statement writes or is not a plain SELECT: ${head}`;
    if (other.length)
      return `platform statement touches tenant data (${[...new Set(other)].join(", ")}): ${head}`;
    return null;
  }
  if (!T.some((w) => TENANT_TABLES.has(w))) return null;
  const a = new Analysis(T);
  a.run(buildBlocks(T));
  return a.violations.length
    ? `tenant scope: ${[...new Set(a.violations)].join("; ")}: ${head}`
    : null;
}

export { PLATFORM_TABLES };
