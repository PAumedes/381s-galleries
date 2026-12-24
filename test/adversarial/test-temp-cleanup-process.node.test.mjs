import process from "node:process";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { setTimeout } from "node:timers";
import { describe, expect, it } from "vitest";
import { makeTempDir } from "../support/temp-dir.mjs";

const HAS_CHROME =
  spawnSync("google-chrome", ["--version"], { stdio: "ignore" }).status === 0;
const RUN = "test/fixtures/temp-cleanup/run.mjs";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Only processes whose profile is inside `tmp`, which this file created. */
function browsers(tmp) {
  return readdirSync("/proc")
    .filter((pid) => /^\d+$/.test(pid))
    .filter((pid) => {
      try {
        return readFileSync(`/proc/${pid}/cmdline`, "utf8").includes(
          `--user-data-dir=${tmp}/`,
        );
      } catch {
        return false;
      }
    })
    .map(Number);
}

function killOurs(tmp) {
  for (const pid of browsers(tmp)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // gone
    }
  }
}

describe.skipIf(!HAS_CHROME)("temp cleanup: adversarial", () => {
  // `timeout -s KILL`, CI runners and job control kill a process GROUP. A
  // detached Chrome is outside it, and no handler can run.
  it("SIGKILL of the runner's process group also ends Chrome", async () => {
    const tmp = makeTempDir("adv-pg-");
    const child = spawn(process.execPath, [RUN, "wait"], {
      detached: true,
      env: { ...process.env, TMPDIR: tmp },
      stdio: ["ignore", "pipe", "ignore"],
    });
    try {
      await new Promise((r) => child.stdout.once("data", r));
      process.kill(-child.pid, "SIGKILL");
      await sleep(3000);
      expect(browsers(tmp)).toEqual([]);
    } finally {
      killOurs(tmp);
    }
  }, 60_000);

  // A "disconnect" listener refs the IPC channel.
  it("a forked script that uses makeTempDir still exits by itself", async () => {
    const child = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        'const m = await import("./test/support/temp-dir.mjs"); m.makeTempDir("adv-ipc-");',
      ],
      { stdio: ["ignore", "ignore", "inherit", "ipc"] },
    );
    const exited = await Promise.race([
      new Promise((r) => child.once("exit", () => r(true))),
      sleep(5000).then(() => false),
    ]);
    if (!exited) child.disconnect();
    expect(exited).toBe(true);
  }, 30_000);

  // Chrome puts a unix socket under TMPDIR (107 byte limit); the profile dir is
  // now part of that path.
  it("launches with a 55 character TMPDIR, as it did before", async () => {
    const base = makeTempDir("adv-len-");
    const tmp = path.join(base, "x".repeat(55 - base.length - 1));
    mkdirSync(tmp);
    const child = spawn(process.execPath, [RUN, "killed"], {
      env: { ...process.env, TMPDIR: tmp },
      stdio: "ignore",
    });
    const code = await new Promise((r) => child.once("exit", r));
    killOurs(tmp);
    expect(code).toBe(0);
  }, 60_000);
});
