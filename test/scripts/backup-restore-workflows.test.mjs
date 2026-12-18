import process from "node:process";
import { spawnSync } from "node:child_process";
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

/** Bodies of the `run: |` blocks (indent 10), one string each. */
function runBodies(text) {
  const out = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (!/^ {8}run: \|/.test(lines[i])) continue;
    let body = "";
    for (let j = i + 1; j < lines.length; j++) {
      if (lines[j].trim() !== "" && !lines[j].startsWith(" ".repeat(10))) break;
      body += lines[j].slice(10) + "\n";
    }
    out.push(body);
  }
  return out;
}

/** Runs the first run script that contains `marker` with exactly this env. */
function runGuard(text, marker, env) {
  const script = runBodies(text).find((b) => b.includes(marker));
  return spawnSync(
    "bash",
    ["--noprofile", "--norc", "-eo", "pipefail", "-c", script],
    {
      env: { PATH: process.env.PATH, ...env },
      encoding: "utf8",
    },
  );
}

const files = { backup: read("backup"), restore: read("restore") };

describe.each(Object.entries(files))("%s.yml (T7.9 owner workflow)", (n, y) => {
  const code = noComments(y);

  it("runs only by hand: workflow_dispatch is the only trigger key", () => {
    const on = /^on:\n((?: {2,}.*\n|\n)+)/m.exec(code)?.[1] ?? "";
    const keys = [...on.matchAll(/^ {2}([\w-]+):/gm)].map((m) => m[1]);
    expect(keys).toEqual(["workflow_dispatch"]);
  });

  it("runs only from main, like deploy", () => {
    expect(code).toMatch(/^ {4}if: github\.ref == 'refs\/heads\/main'$/m);
  });

  it("every run step uses shell: bash (pipefail), so `| tee` cannot hide a failure", () => {
    const steps = code.split(/^ {6}- /m).slice(1);
    const withRun = steps.filter((st) => /^ {8}run: \|/m.test(st));
    expect(withRun.length).toBeGreaterThan(0);
    for (const st of withRun) expect(st).toMatch(/^ {8}shell: bash$/m);
  });

  it("no `${{ }}` expression inside any run script (values go through env)", () => {
    for (const run of runBodies(code)) expect(run).not.toContain("${{");
  });

  it("every ::error:: is followed by exit 1", () => {
    const lines = code.split("\n");
    lines.forEach((l, i) => {
      if (l.includes("::error::")) expect(lines[i + 1].trim()).toBe("exit 1");
    });
  });

  it("shares the cloudflare queue (never overlaps a deploy), without cancelling", () => {
    expect(code).toMatch(
      /^concurrency:\n {2}group: cloudflare\n {2}cancel-in-progress: false/m,
    );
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

describe("guards run with bad inputs", () => {
  const GOOD = "00000085-0000024c-00004c6d-8e61cecd2d32c5c3d1b1b8a5f2cbe7ef";
  const MARK = 'CONFIRM" != "RESTAURAR"';
  it.each([
    ["wrong confirmation", { BOOKMARK: GOOD, CONFIRM: "restaurar" }],
    ["empty confirmation", { BOOKMARK: GOOD, CONFIRM: "" }],
    ["confirmation with space", { BOOKMARK: GOOD, CONFIRM: "RESTAURAR " }],
    ["short bookmark", { BOOKMARK: "0000", CONFIRM: "RESTAURAR" }],
    [
      "bookmark with injection",
      { BOOKMARK: `${GOOD}; id`, CONFIRM: "RESTAURAR" },
    ],
    ["empty bookmark", { BOOKMARK: "", CONFIRM: "RESTAURAR" }],
  ])("restore refuses: %s", (_n, env) => {
    const r = runGuard(files.restore, MARK, env);
    expect(r.status).not.toBe(0);
    expect(r.stdout).toContain("::error::");
  });
  it("restore accepts exactly RESTAURAR and a well-formed bookmark", () => {
    const r = runGuard(files.restore, MARK, {
      BOOKMARK: GOOD,
      CONFIRM: "RESTAURAR",
    });
    expect(r.status).toBe(0);
  });
  it.each(["false", "", "True"])("backup refuses when REPO_PRIVATE=%j", (v) => {
    const r = runGuard(files.backup, "REPO_PRIVATE", { REPO_PRIVATE: v });
    expect(r.status).not.toBe(0);
    expect(r.stdout).toContain("::error::");
  });
  it("backup goes on when the repository is private", () => {
    expect(
      runGuard(files.backup, "REPO_PRIVATE", { REPO_PRIVATE: "true" }).status,
    ).toBe(0);
  });
  it.each([
    ["backup", files.backup],
    ["restore", files.restore],
  ])("%s refuses without Cloudflare secrets", (_n, y) => {
    const r = runGuard(y, '[ -z "$CLOUDFLARE_API_TOKEN" ]', {});
    expect(r.status).not.toBe(0);
  });
});
