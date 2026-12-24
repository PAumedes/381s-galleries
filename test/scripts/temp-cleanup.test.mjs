import process from "node:process";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const RUN = "test/fixtures/temp-cleanup/run.mjs";

// The isolated TMPDIR of one test: every child below writes only there.
let tmp;
beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), "tc-"));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

function start(args, env = {}) {
  const child = spawn(process.execPath, args, {
    env: { ...process.env, ...env, TMPDIR: tmp },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  const done = new Promise((r) =>
    child.on("close", (code, signal) => r({ code, signal, out: () => out })),
  );
  return { child, done, out: () => out };
}

/** Live (non-zombie) processes whose command line mentions the isolated dir. */
function browsers() {
  return readdirSync("/proc")
    .filter((pid) => /^\d+$/.test(pid))
    .filter((pid) => {
      try {
        return readFileSync(`/proc/${pid}/cmdline`, "utf8").includes(
          `--user-data-dir=${tmp}`,
        );
      } catch {
        return false;
      }
    });
}

function expectClean() {
  expect(readdirSync(tmp)).toEqual([]);
  expect(browsers()).toEqual([]);
}

describe.skipIf(!existsSync("/proc"))("temp directories are removed", () => {
  it.each(["killed", "throws", "exit", "bundle"])(
    "plain node, %s",
    async (mode) => {
      const r = await start([RUN, mode]).done;
      expect(r.code, r.out()).toBe(mode === "throws" ? 1 : 0);
      expectClean();
    },
  );

  it.each(["SIGINT", "SIGTERM", "SIGHUP"])(
    "plain node, %s with the browser running",
    async (signal) => {
      const p = start([RUN, "wait"]);
      await expect
        .poll(p.out, { timeout: 25_000, interval: 50 })
        .toContain("ready");
      p.child.kill(signal);
      const r = await p.done;
      // The signal still ends the process as it would have without cleanup.
      expect(r.signal).toBe(signal);
      expectClean();
    },
  );

  const vitest = (fixture) =>
    start(
      [
        "node_modules/vitest/vitest.mjs",
        "run",
        "--config",
        "test/fixtures/temp-cleanup/vitest.config.mjs",
      ],
      { FIXTURE: fixture },
    );

  it("vitest: failing test, timed-out test and file-level bundle", async () => {
    const r = await vitest("leaky").done;
    expect(r.out()).toContain("2 failed");
    expectClean();
  }, 60_000);

  it.each(["SIGINT", "SIGTERM"])(
    "vitest: %s to the main process mid-test",
    async (signal) => {
      const p = vitest("hang");
      await expect
        .poll(() => browsers().length, { timeout: 25_000, interval: 50 })
        .toBeGreaterThan(0);
      p.child.kill(signal);
      await p.done;
      // The workers may finish just after the main process. An interrupted
      // vitest leaves its own cache dir behind, so look only for ours.
      const ours = () =>
        readdirSync(tmp).filter((f) => /^(chrome|bundle)-|chrom/i.test(f));
      await expect
        .poll(() => [...ours(), ...browsers()], {
          timeout: 10_000,
          interval: 50,
        })
        .toEqual([]);
    },
    60_000,
  );
});

describe("temp directory guard", () => {
  const sources = (dir) =>
    readdirSync(dir, { recursive: true })
      .filter((f) => /\.(mjs|js|ts|tsx)$/.test(f))
      .map((f) => path.join(dir, f));

  it("only test/support/temp-dir.mjs calls mkdtemp", () => {
    const allowed = [
      path.join("test", "support", "temp-dir.mjs"),
      // Creates the isolated TMPDIR this file asserts on.
      path.join("test", "scripts", "temp-cleanup.test.mjs"),
    ];
    const offenders = [...sources("test"), ...sources("scripts")].filter(
      (f) => !allowed.includes(f) && /\bmkdtemp/.test(readFileSync(f, "utf8")),
    );
    expect(offenders).toEqual([]);
  });

  it("the Node and DOM test projects remove temp directories after each file", () => {
    const config = readFileSync("vitest.config.ts", "utf8");
    expect(config.match(/temp-dir-setup\.mjs/g)).toHaveLength(2);
  });
});
