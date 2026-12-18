import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const wf = (n) =>
  readFileSync(`.github/workflows/${n}.yml`, "utf8")
    .split("\n")
    .filter((l) => !/^\s*#/.test(l))
    .join("\n");

describe("backup.yml", () => {
  it("refuses to export unless the repository is private (artifact holds tenant data and encrypted Google tokens)", () => {
    const code = wf("backup");
    const check =
      /repository\.private|repository\.visibility|private\s*==|visibility/;
    expect(code).toMatch(check);
    expect(code.search(check)).toBeLessThan(code.indexOf("wrangler d1 export"));
  });

  it("shares the `cloudflare` concurrency group so an export never runs in the middle of a migration deploy", () => {
    expect(wf("backup")).toMatch(/^concurrency:\n {2}group: cloudflare/m);
  });

  it("only runs from main like Deploy (a dispatch from another branch uses that branch's wrangler.jsonc and workflow with the production secrets)", () => {
    expect(wf("backup")).toMatch(/github\.ref\s*==\s*'refs\/heads\/main'/);
  });
});

describe("restore.yml", () => {
  it("only runs from main like Deploy (the DB binding and the wrangler.jsonc come from the dispatched ref)", () => {
    expect(wf("restore")).toMatch(/github\.ref\s*==\s*'refs\/heads\/main'/);
  });
});

describe("DEPLOY.md 'Volver la base atrás'", () => {
  it("tells the owner what to do about the deployed code vs the restored schema (restoring to a pre-migration bookmark rolls back d1_migrations; a Deploy must re-apply them)", () => {
    const md = readFileSync("DEPLOY.md", "utf8");
    const s = md.slice(md.indexOf("### Volver la base atrás"));
    const section = s.slice(0, s.indexOf("\n### ", 10));
    expect(section).toMatch(
      /(despu[eé]s de restaurar|tras restaurar)[^\n]*Deploy/i,
    );
  });
});
