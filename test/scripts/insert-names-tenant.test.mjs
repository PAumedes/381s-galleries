import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { describe, expect, it } from "vitest";

// T7.2z: with the tenant_id DEFAULT gone (migration 0031) every INSERT must
// name its tenant, and no ON CONFLICT may target the old key-only indexes.
// Drizzle inserts are checked by `tsc` (the column is required); this scans the
// raw SQL of app/, workers/ and scripts/ (the OLD code that runs on the new
// schema during a deploy is exactly this code).
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const TABLES =
  "clients|galleries|delivery_rounds|photos|visitors|photo_versions|favorites|photo_approvals|downloads|gallery_views|rate_limits|settings|ignored_folders";

function walk(dir, out = []) {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|mjs|js)$/.test(n) && !/\.test\./.test(n)) out.push(p);
  }
  return out;
}
const sources = ["app", "workers", "scripts"].flatMap((d) => {
  try {
    return walk(join(ROOT, d));
  } catch {
    return [];
  }
});

export function offenders(src) {
  const bad = [];
  // INSERT / REPLACE with or without a column list. A column list with a
  // run-time part (`${...}`) is flagged unless `tenant_id` is in it literally.
  const re = new RegExp(
    `(?:INSERT\\s+(?:OR\\s+\\w+\\s+)?|REPLACE\\s+)INTO\\s+[\`"]?(${TABLES})[\`"]?\\s*(\\(([^)]*)\\))?`,
    "gi",
  );
  for (const m of src.matchAll(re)) {
    if (!m[2]) bad.push(`INSERT/REPLACE INTO ${m[1]} without a column list`);
    else if (!/\btenant_id\b/.test(m[3]))
      bad.push(`INSERT INTO ${m[1]} (${m[3]}) omits tenant_id`);
  }
  // Conflict targets must include tenant_id (the key-only indexes are gone).
  for (const m of src.matchAll(/ON\s+CONFLICT\s*\(([^)]*)\)/gi))
    if (!/\btenant_id\b/.test(m[1])) bad.push(`ON CONFLICT (${m[1]})`);
  return bad;
}

describe("T7.2z raw SQL inserts name their tenant", () => {
  it("scans real files (not vacuous)", () => {
    expect(sources.length).toBeGreaterThan(100);
    const hits = sources.filter((f) =>
      /INSERT\s+(OR\s+\w+\s+)?INTO/i.test(readFileSync(f, "utf8")),
    );
    expect(hits.length).toBeGreaterThanOrEqual(8);
  });

  it("no INSERT omits tenant_id and no ON CONFLICT(key) remains in app/, workers/, scripts/", () => {
    const bad = sources.flatMap((f) =>
      offenders(readFileSync(f, "utf8")).map((o) => `${f}: ${o}`),
    );
    expect(bad).toEqual([]);
  });

  it("the scanner flags what it should", () => {
    expect(offenders("INSERT INTO settings (key, value) VALUES (1,2)")).toEqual(
      ["INSERT INTO settings (key, value) omits tenant_id"],
    );
    expect(
      offenders("INSERT OR IGNORE INTO favorites (gallery_id) SELECT 1"),
    ).toHaveLength(1);
    expect(offenders('insert into "photos" (id) values (1)')).toHaveLength(1);
    expect(offenders("ON CONFLICT(key) DO NOTHING")).toHaveLength(1);
    expect(offenders("INSERT INTO settings VALUES (1,2,3)")).toHaveLength(1);
    expect(
      offenders("REPLACE INTO settings (key, value) VALUES (1,2)"),
    ).toHaveLength(1);
    expect(
      offenders("INSERT INTO gallery_views (${cols.join(',')}) SELECT 1"),
    ).toHaveLength(1);
    expect(
      offenders("INSERT INTO gallery_views (tenant_id, ${cols}) SELECT 1"),
    ).toEqual([]);
    expect(
      offenders(
        "INSERT INTO settings (tenant_id,key) VALUES (1,2) ON CONFLICT (tenant_id, key) DO NOTHING",
      ),
    ).toEqual([]);
    expect(
      offenders(
        "INSERT INTO settings (tenant_id, key, value) VALUES (1,2,3) ON CONFLICT(tenant_id, key) DO NOTHING",
      ),
    ).toEqual([]);
  });
});
