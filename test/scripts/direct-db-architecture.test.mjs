import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { URL, fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  EXEMPT_FILES,
  compareToAllowlist,
  countUsages,
  scanDirectDb,
} from "../support/direct-db-scan.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const allowlist = JSON.parse(
  readFileSync(
    join(ROOT, "test/architecture/direct-db-allowlist.json"),
    "utf8",
  ),
);

function fakeRoot(files) {
  const root = mkdtempSync(join(tmpdir(), "ddb-"));
  for (const [p, src] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), src);
  }
  return root;
}

describe("T7.1 architecture: no direct DB access outside forTenant", () => {
  it("the real tree matches the checked-in allow-list exactly (no new site, none stale)", () => {
    expect(compareToAllowlist(scanDirectDb(ROOT), allowlist.sites)).toEqual([]);
  });

  it("the allow-list is data: file -> positive integer count, sorted, only app/ and workers/", () => {
    const keys = Object.keys(allowlist.sites);
    expect(keys).toEqual([...keys].sort());
    for (const [f, n] of Object.entries(allowlist.sites)) {
      expect(f).toMatch(/^(app|workers)\//);
      expect(Number.isInteger(n) && n > 0).toBe(true);
    }
    expect(typeof allowlist.about).toBe("string");
  });

  it("the entry module and the drizzle factory are the only exemptions", () => {
    expect(EXEMPT_FILES).toEqual([
      "app/db/index.ts",
      "app/lib/server/tenant-db.ts",
    ]);
    for (const f of EXEMPT_FILES) expect(allowlist.sites[f]).toBeUndefined();
  });

  it("the new tenant code does not use the database directly", () => {
    for (const f of [
      "app/lib/server/tenant-host.ts",
      "app/lib/server/tenant-resolve.ts",
      "app/lib/server/tenant-gate.ts",
      "app/lib/server/tenant.ts",
      "workers/app.ts",
    ])
      expect(allowlist.sites[f]).toBeUndefined();
  });

  it("the proof route goes through forTenant", () => {
    expect(allowlist.sites["app/routes/admin.g.$id.card.tsx"]).toBeUndefined();
    const src = readFileSync(
      join(ROOT, "app/routes/admin.g.$id.card.tsx"),
      "utf8",
    );
    expect(src).toContain("forTenant(");
  });
});

describe("T7.1 architecture: the scanner and the comparison", () => {
  it.each([
    ["env.DB.prepare('x')", 1],
    ["e.DB.batch([])", 1],
    ["getDb(env)", 1],
    ["getDb (env)", 1],
    ["env['DB']", 1],
    ["const { DB } = env;", 1],
    ["const { DB, X } = this.env;", 1],
    ["env.DB.prepare(a); getDb(env); env.DB.batch(b)", 3],
    ["// env.DB.prepare('x')\nconst a = 1", 0],
    ["/* getDb(env) */ const a = 1", 0],
    ["/*\n env.DB\n*/", 0],
    ["import { getDb } from './db'", 1],
    ["import { getDb as g } from '../../db';\ng(env)", 1],
    ["import * as db from '../db'", 1],
    ["import db from '../db'", 1],
    ["import { schema, nowIso } from '../db'", 0],
    ["import { getDb } from './other'", 0],
    ["const g = getDb;", 1],
    ["x.getDb(e)", 1],
    ["function f({ DB }) {}", 1],
    ["function f({ DB: d }) {}", 1],
    ["const { env: { DB } } = ctx", 1],
    ["const p = 'a//b'; env.DB.prepare('x')", 1],
    ["const s = '/*'; env.DB.prepare('x'); const t = '*/'", 1],
    ["const s = 'env.DB and getDb(env)'", 0],
    ["const s = `getDb`", 0],
    ["type T = Pick<Env, 'DB'>", 0],
    ["const o = { ...env, DB: wrapped }", 0],
    ["const DBX = 1; DB_NAME", 0],
    ["forTenant(env, id).db", 0],
  ])("countUsages(%j) = %i", (src, n) => {
    expect(countUsages(src)).toBe(n);
  });

  it("scanDirectDb skips tests and the exempt files, and finds nested files", () => {
    const root = fakeRoot({
      "app/a.ts": "env.DB.prepare('x')",
      "app/deep/er/b.tsx": "getDb(env)\ngetDb(env)",
      "app/c.test.ts": "env.DB",
      "app/db/index.ts": "export const getDb = (e) => getDb(e)",
      "app/lib/server/tenant-db.ts": "env.DB",
      "workers/w.ts": "env.DB",
      "other/x.ts": "env.DB",
      "app/clean.ts": "const a = 1",
    });
    expect(scanDirectDb(root)).toEqual({
      "app/a.ts": 1,
      "app/deep/er/b.tsx": 2,
      "workers/w.ts": 1,
    });
  });

  it("fails on a new unlisted site, on growth, on shrinkage and on a listed file without use", () => {
    expect(compareToAllowlist({ "app/a.ts": 1 }, { "app/a.ts": 1 })).toEqual(
      [],
    );
    expect(compareToAllowlist({ "app/n.ts": 1 }, {}).join()).toMatch(
      /NEW.*app\/n\.ts/,
    );
    expect(
      compareToAllowlist({ "app/a.ts": 2 }, { "app/a.ts": 1 }).join(),
    ).toMatch(/app\/a\.ts/);
    expect(
      compareToAllowlist({ "app/a.ts": 1 }, { "app/a.ts": 2 }).join(),
    ).toMatch(/stale/);
    expect(compareToAllowlist({}, { "app/gone.ts": 1 }).join()).toMatch(
      /app\/gone\.ts is listed/,
    );
  });
});
