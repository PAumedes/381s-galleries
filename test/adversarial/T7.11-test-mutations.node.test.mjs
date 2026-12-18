import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Mutation check of test/scripts/backup-restore-workflows.test.mjs: a mutated
// workflow that the owner's test file must reject. `survives` = test file exits 0.
const root = resolve(".");
function survives(file, mutate) {
  const dir = mkdtempSync(join(tmpdir(), "t711mut-"));
  mkdirSync(join(dir, ".github/workflows"), { recursive: true });
  mkdirSync(join(dir, "test/scripts"), { recursive: true });
  for (const n of ["backup", "restore"]) {
    const src = readFileSync(join(root, `.github/workflows/${n}.yml`), "utf8");
    writeFileSync(
      join(dir, `.github/workflows/${n}.yml`),
      n === file ? mutate(src) : src,
    );
  }
  copyFileSync(
    join(root, "test/scripts/backup-restore-workflows.test.mjs"),
    join(dir, "test/scripts/backup-restore-workflows.test.mjs"),
  );
  symlinkSync(join(root, "node_modules"), join(dir, "node_modules"));
  writeFileSync(
    join(dir, "vitest.config.mjs"),
    'export default { test: { include: ["test/scripts/*.test.mjs"] } };',
  );
  const r = spawnSync(
    "node",
    [
      join(root, "node_modules/vitest/vitest.mjs"),
      "run",
      "--root",
      dir,
      "test/scripts/backup-restore-workflows.test.mjs",
    ],
    { cwd: dir, encoding: "utf8" },
  );
  return r.status === 0;
}

describe("backup-restore-workflows.test.mjs must catch these workflow mutations", () => {
  it("rejects an issue_comment trigger (anyone who can comment would run Restore with secrets)", () => {
    expect(
      survives("restore", (y) =>
        y.replace(
          "on:\n  workflow_dispatch:",
          "on:\n  issue_comment:\n  workflow_dispatch:",
        ),
      ),
    ).toBe(false);
  });

  it("rejects a repository_dispatch trigger", () => {
    expect(
      survives("backup", (y) =>
        y.replace(
          "on:\n  workflow_dispatch:",
          "on:\n  repository_dispatch:\n  workflow_dispatch:",
        ),
      ),
    ).toBe(false);
  });

  it("rejects an input interpolated through an expression function (format/toJSON) into the script", () => {
    expect(
      survives("restore", (y) =>
        y.replace(
          'if [ "$CONFIRM" != "RESTAURAR" ]; then',
          'echo "${{ format(\'{0}\', inputs.bookmark) }}"\n          if [ "$CONFIRM" != "RESTAURAR" ]; then',
        ),
      ),
    ).toBe(false);
  });

  it("rejects a confirmation guard that no longer exits", () => {
    expect(
      survives("restore", (y) =>
        y.replace(
          /(No se restauró nada: en 'confirm'[^\n]*\n\s*)exit 1/,
          "$1true",
        ),
      ),
    ).toBe(false);
  });

  it("rejects a bookmark guard that no longer exits", () => {
    expect(
      survives("restore", (y) =>
        y.replace(
          /(Copialo entero, sin espacios ni comillas\."\n\s*)exit 1/,
          "$1true",
        ),
      ),
    ).toBe(false);
  });
});

describe("harness sanity (these must hold for the checks above to mean anything)", () => {
  it("the unmutated workflows pass the owner's test file", () => {
    expect(survives("restore", (y) => y)).toBe(true);
  });
  it("a pull_request trigger is caught", () => {
    expect(
      survives("restore", (y) =>
        y.replace(
          "on:\n  workflow_dispatch:",
          "on:\n  pull_request:\n  workflow_dispatch:",
        ),
      ),
    ).toBe(false);
  });
});
