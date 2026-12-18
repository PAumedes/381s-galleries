import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// T7.9/T7.10: the owner never opens a terminal, so the backup and the restore
// are manual GitHub workflows. Structural checks on the text (no YAML parser).
const read = (n) => readFileSync(`.github/workflows/${n}.yml`, "utf8");
const noComments = (t) =>
  t
    .split("\n")
    .filter((l) => !/^\s*#/.test(l))
    .join("\n");

const files = { backup: read("backup"), restore: read("restore") };

describe.each(Object.entries(files))("%s.yml (T7.9 owner workflow)", (n, y) => {
  const code = noComments(y);

  it("runs only by hand (workflow_dispatch, nothing else)", () => {
    const on = /^on:\n((?: {2}.*\n|\n)+)/m.exec(code)?.[1] ?? "";
    expect(on).toMatch(/^ {2}workflow_dispatch:/m);
    expect(on).not.toMatch(/^ {2}(push|pull_request|schedule|workflow_run)/m);
  });

  it("reads the repository only (no write permission)", () => {
    expect(code).toMatch(/^permissions:\n {2}contents: read$/m);
    expect(code).not.toMatch(/: write/);
  });

  it("checks both Cloudflare secrets with the same message as deploy", () => {
    expect(code).toContain('[ -z "$CLOUDFLARE_API_TOKEN" ]');
    expect(code).toContain('[ -z "$CLOUDFLARE_ACCOUNT_ID" ]');
    expect(code).toContain("Faltan los secrets CLOUDFLARE_API_TOKEN");
  });

  it("secrets only at step level, never printed or in a job-level env", () => {
    expect(/^ {4}env:\n((?: {6}\S.*\n)+)/m.exec(y)?.[1] ?? "").not.toMatch(
      /secrets\./,
    );
    expect(code).not.toMatch(/echo[^\n]*\$\{?CLOUDFLARE_API_TOKEN/);
    expect(code).not.toMatch(/\bset -x\b|--debug/);
  });

  it("third-party actions are pinned to a commit SHA", () => {
    for (const m of y.matchAll(/uses:\s*(\S+)/g))
      if (!m[1].startsWith("./")) expect(m[1]).toMatch(/@[0-9a-f]{40}$/);
  });

  it("uses the same D1 binding name as deploy (DB), no hard-coded database id", () => {
    expect(code).toMatch(/wrangler d1 time-travel \w+ DB/);
    expect(code).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-/);
  });

  it("writes a Spanish job summary", () => {
    expect(code).toContain("$GITHUB_STEP_SUMMARY");
  });

  it(`${n}: no workflow input is interpolated into a shell script`, () => {
    for (const run of code.split(/^\s+run: \|?/m).slice(1))
      expect(run.split(/\n {6}- /)[0]).not.toMatch(
        /\$\{\{\s*(inputs|github\.event)/,
      );
  });
});

describe("backup.yml", () => {
  const code = noComments(files.backup);
  it("prints the bookmark and exports remotely to a .sql file", () => {
    expect(code).toContain("wrangler d1 time-travel info DB");
    expect(code).toMatch(/file="[^"]*\.sql"/);
    expect(code).toContain('wrangler d1 export DB --remote --output "$file"');
  });
  it("uploads the .sql as an artifact kept 7 days, failing if it is missing", () => {
    expect(code).toMatch(/actions\/upload-artifact@/);
    expect(code).toMatch(/retention-days: 7\b/);
    expect(code).toMatch(/if-no-files-found: error/);
  });
  it("the summary names the bookmark and the file", () => {
    expect(code).toMatch(/GITHUB_STEP_SUMMARY/);
    expect(code).toMatch(/[Bb]ookmark/);
    expect(code).toMatch(/\.sql/);
  });
  it("documents that the file holds the owner's data", () => {
    expect(files.backup).toMatch(/private/i);
  });
});

describe("restore.yml", () => {
  const y = files.restore;
  const code = noComments(y);
  it("has the inputs bookmark and confirm, both required", () => {
    expect(code).toMatch(/^ {6}bookmark:\n(?: {8}.*\n)*? {8}required: true/m);
    expect(code).toMatch(/^ {6}confirm:\n(?: {8}.*\n)*? {8}required: true/m);
  });
  it("passes the inputs through env, not into the script text", () => {
    expect(code).toMatch(/BOOKMARK: \$\{\{ inputs\.bookmark \}\}/);
    expect(code).toMatch(/CONFIRM: \$\{\{ inputs\.confirm \}\}/);
  });
  it("refuses unless confirm is exactly RESTAURAR, in Spanish, before touching Cloudflare", () => {
    const guard = code.indexOf('"$CONFIRM" != "RESTAURAR"');
    expect(guard).toBeGreaterThan(-1);
    expect(code).toContain("::error::");
    expect(guard).toBeLessThan(code.indexOf("wrangler"));
    expect(guard).toBeLessThan(code.indexOf("actions/checkout"));
  });
  it("validates the bookmark shape before use", () => {
    expect(code).toMatch(/\[\[ ?"\$BOOKMARK" =~ /);
    expect(code.indexOf('$BOOKMARK" =~')).toBeLessThan(
      code.indexOf("wrangler"),
    );
  });
  it("records the previous bookmark, restores with --bookmark, and says how to undo", () => {
    const info = code.indexOf("wrangler d1 time-travel info DB");
    const restore = code.indexOf(
      'wrangler d1 time-travel restore DB --bookmark="$BOOKMARK"',
    );
    expect(info).toBeGreaterThan(-1);
    expect(restore).toBeGreaterThan(info);
    expect(code).toMatch(/anterior/);
  });
  it("shares the deploy queue so it never runs during a deploy", () => {
    expect(code).toMatch(
      /^concurrency:\n {2}group: cloudflare\n {2}cancel-in-progress: false/m,
    );
  });
});
