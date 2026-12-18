import process from "node:process";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Runs the REAL `run:` script of a workflow step against a stubbed `pnpm`,
// the way GitHub runs it: default shell is `bash -e {0}` (NO pipefail) unless
// the step says `shell: bash`.
const wf = (n) => readFileSync(`.github/workflows/${n}.yml`, "utf8");

function stepScript(yaml, name) {
  const lines = yaml.split("\n");
  const at = lines.findIndex((l) => l.trim() === `- name: ${name}`);
  if (at < 0) throw new Error(`no step ${name}`);
  const end = lines.findIndex((l, i) => i > at && /^ {6}- /.test(l));
  const block = lines.slice(at, end < 0 ? undefined : end);
  const r = block.findIndex((l) => /^ {8}run: \|/.test(l));
  const body = [];
  for (const l of block.slice(r + 1)) {
    if (l.trim() !== "" && !l.startsWith(" ".repeat(10))) break;
    body.push(l.slice(10));
  }
  return {
    script: body.join("\n"),
    pipefail: block.some((l) => /shell:\s*bash/.test(l)),
  };
}

function runStep(yaml, name, { env, pnpmStub }) {
  const dir = mkdtempSync(join(tmpdir(), "t711-"));
  const bin = join(dir, "bin");
  execFileSync("mkdir", ["-p", bin]);
  writeFileSync(join(bin, "pnpm"), `#!/bin/bash\n${pnpmStub}\n`);
  chmodSync(join(bin, "pnpm"), 0o755);
  const ghEnv = join(dir, "github_env");
  writeFileSync(ghEnv, "");
  const { script, pipefail } = stepScript(yaml, name);
  writeFileSync(join(dir, "step.sh"), script);
  const res = spawnSync(
    "bash",
    [
      "--noprofile",
      "--norc",
      "-e",
      ...(pipefail ? ["-o", "pipefail"] : []),
      join(dir, "step.sh"),
    ],
    {
      cwd: dir,
      env: { PATH: `${bin}:${process.env.PATH}`, GITHUB_ENV: ghEnv, ...env },
      encoding: "utf8",
    },
  );
  return {
    status: res.status,
    ghEnv: readFileSync(ghEnv, "utf8"),
    out: res.stdout,
  };
}

const GOOD = "00000085-0000024c-00004c6d-8e61cecd2d32c5c3d1b1b8a5f2cbe7ef";
const OTHER = "00000090-00000111-00004d00-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const PREV = "00000099-00000222-00004e00-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

describe("restore.yml step 'Restore'", () => {
  it("a failing `wrangler d1 time-travel restore` fails the step (no `| tee` swallowing the exit code)", () => {
    const r = runStep(wf("restore"), "Restore", {
      env: { BOOKMARK: GOOD },
      pnpmStub: 'echo "X [ERROR] bookmark not found for this database"; exit 1',
    });
    // Today: status 0, so the next step prints "Base restaurada" for a restore that never happened.
    expect(r.status).not.toBe(0);
  });

  it("undo bookmark is the PREVIOUS bookmark even if wrangler prints a different restored-to bookmark first", () => {
    const r = runStep(wf("restore"), "Restore", {
      env: { BOOKMARK: GOOD },
      pnpmStub: [
        `echo "Restoring database DB from bookmark ${GOOD}"`,
        `echo "Database DB restored back to bookmark ${OTHER}"`,
        `echo "To undo this operation, you can restore to the previous bookmark: ${PREV}"`,
      ].join("\n"),
    });
    expect(r.ghEnv).toContain(`PRINTED_BOOKMARK=${PREV}`);
  });
});

describe("backup.yml step 'Time Travel bookmark'", () => {
  it("a failing `time-travel info` (bad token, API down) fails the step instead of continuing with an empty bookmark", () => {
    const r = runStep(wf("backup"), "Time Travel bookmark", {
      env: {},
      pnpmStub: 'echo "Authentication error [code: 10000]"; exit 1',
    });
    expect(r.status).not.toBe(0);
  });
});
