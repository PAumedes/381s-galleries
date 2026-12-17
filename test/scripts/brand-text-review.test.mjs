import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { URL, fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = join(fileURLToPath(new URL("../../", import.meta.url)), "app");

function walk(dir, out = []) {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(f)) out.push(p);
  }
  return out;
}
const rel = (f) => f.slice(ROOT.length + 1);
const files = walk(ROOT);

/** T7.7 text review: no owner-only text or host in what any tenant can see. */
describe("T7.7 text review", () => {
  it("no UI dictionary, component or route names the owner's studio or host", () => {
    // photo-fit.ts: a localStorage key (invisible; renaming it would reset the saved choice).
    const allowed = new Set(["components/admin/photo-fit.ts"]);
    const hits = files
      .filter((f) => /^(i18n|components|routes)\//.test(rel(f)))
      .filter((f) => !allowed.has(rel(f)))
      .filter((f) => /381/.test(readFileSync(f, "utf8")));
    expect(hits.map(rel)).toEqual([]);
  });

  it("tenant #1's env brand (STUDIO_NAME, TIMEZONE, PUBLIC_ORIGIN) is read in a few places only", () => {
    const allowed = new Set([
      "lib/server/tenant-brand.ts",
      "lib/server/tenant.ts",
      "lib/server/public-url.ts",
      "lib/server/legacy-redirect.ts",
      "lib/server/oauth-origin.ts",
      "lib/server/visitor-info.ts",
      "env.d.ts",
    ]);
    const hits = files
      .filter((f) => !allowed.has(rel(f)))
      .filter((f) =>
        /env\.(STUDIO_NAME|TIMEZONE|PUBLIC_ORIGIN)\b|validPublicOrigin\(/.test(
          readFileSync(f, "utf8"),
        ),
      );
    expect(hits.map(rel)).toEqual([]);
  });

  it("the legacy tenant default is neutral, not the owner's name", () => {
    expect(
      readFileSync(join(ROOT, "lib/server/tenant.ts"), "utf8"),
    ).not.toMatch(/381/);
  });
});
