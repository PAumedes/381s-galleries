import { countUsages } from "../support/direct-db-scan.mjs";
import { describe, expect, it } from "vitest";

describe("T7.1 adversarial: direct-DB scanner can be evaded", () => {
  it.each([
    [
      "// inside a string literal hides the rest of the line",
      `const p = "a//b"; env.DB.prepare("x");`,
    ],
    [
      "/* inside a string hides code up to a later */",
      `const s = "/*"; env.DB.prepare("x"); const t = "*/";`,
    ],
    [
      "import alias then call",
      `import { getDb as g } from "../../db";\nexport const f = (e) => g(e);`,
    ],
    ["alias by assignment", `const g = getDb;\ng(env);`],
    [
      "destructured parameter",
      `export async function f({ DB }: Env) { return DB.prepare("x"); }`,
    ],
    ["destructure via a typed cast", `const { DB } = (globalThis as any).ENV;`],
  ])("still counts a use: %s", (_n, src) => {
    expect(countUsages(src)).toBeGreaterThan(0);
  });
});
