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
const PUBLIC = join(ROOT, "..", "public");
const TEXT_EXT = /\.(ts|tsx|json|webmanifest|txt|html|css)$/;
const publicFiles = readdirSync(PUBLIC, { recursive: true })
  .map((f) => join(PUBLIC, String(f)))
  .filter((f) => statSync(f).isFile() && TEXT_EXT.test(f));
/** Any read of the env brand: `x.NAME`, `x["NAME"]`, `const { NAME } = env`. */
const ENV_BRAND =
  /\b\w+\??\.(STUDIO_NAME|TIMEZONE|PUBLIC_ORIGIN)\b|\[\s*["'`](STUDIO_NAME|TIMEZONE|PUBLIC_ORIGIN)["'`]\s*\]|\{[^}]*\b(STUDIO_NAME|TIMEZONE|PUBLIC_ORIGIN)\b[^}]*\}\s*=|validPublicOrigin\(/;
const rel = (f) => f.slice(ROOT.length + 1);
const files = walk(ROOT);

/** T7.7 text review: no owner-only text or host in what any tenant can see. */
describe("T7.7 text review", () => {
  it("no UI dictionary, component or route names the owner's studio or host", () => {
    // photo-fit.ts: a localStorage key (invisible; renaming it would reset the saved choice).
    // The rest: internal labels that no tenant sees (crypto domain-separation
    // strings, a PRNG seed). Visible text must never name the owner.
    const allowed = new Set([
      "components/admin/photo-fit.ts",
      "env.d.ts", // a doc comment on a type
      "lib/server/crypto.ts",
      "lib/server/token-crypto.ts",
      "lib/server/oauth-state.ts",
      "lib/server/fixtures.ts",
      "lib/preview-device.ts",
    ]);
    const hits = files
      .filter((f) => !allowed.has(rel(f)))
      .filter((f) => /381/.test(readFileSync(f, "utf8")));
    expect(hits.map(rel)).toEqual([]);
    expect(
      publicFiles.filter((f) => /381/.test(readFileSync(f, "utf8"))),
    ).toEqual([]);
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
      .filter((f) => ENV_BRAND.test(readFileSync(f, "utf8")));
    expect(hits.map(rel)).toEqual([]);
  });

  it("the env-brand pattern bites on each way of reading it", () => {
    for (const bad of [
      "const a = env.STUDIO_NAME;",
      "const a = this.env.TIMEZONE;",
      "const a = e.PUBLIC_ORIGIN;",
      "const a = cfg?.TIMEZONE;",
      'const a = env["STUDIO_NAME"];',
      "const a = env['PUBLIC_ORIGIN'];",
      "const { STUDIO_NAME } = env;",
      "const { DB, TIMEZONE: tz } = env;",
      "validPublicOrigin(env)",
    ])
      expect(ENV_BRAND.test(bad), bad).toBe(true);
    for (const ok of ["const a = env.DB;", "const TIMEZONES = 1;"])
      expect(ENV_BRAND.test(ok), ok).toBe(false);
  });

  it("the legacy tenant default is neutral, not the owner's name", () => {
    expect(
      readFileSync(join(ROOT, "lib/server/tenant.ts"), "utf8"),
    ).not.toMatch(/381/);
  });
});
