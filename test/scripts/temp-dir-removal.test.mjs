import process from "node:process";
import { spawn } from "node:child_process";
import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { makeTempDir } from "../support/temp-dir.mjs";

/** Runs the fixture in its own TMPDIR, signalling it once it is ready. */
async function run(mode, signal) {
  const tmp = makeTempDir("tr-");
  const child = spawn(
    process.execPath,
    ["test/fixtures/temp-cleanup/late-write.mjs", mode],
    { env: { ...process.env, TMPDIR: tmp }, stdio: ["ignore", "pipe", "pipe"] },
  );
  let out = "";
  child.stderr.on("data", (d) => (out += d));
  child.stdout.on("data", (d) => {
    out += d;
    if (signal && String(d).includes("ready")) child.kill(signal);
  });
  const end = await new Promise((r) =>
    child.on("close", (code, sig) => r({ code, signal: sig })),
  );
  return { ...end, out, left: readdirSync(tmp) };
}

describe("temp directory removal with a late writer", () => {
  it("removes a directory written to while it is being removed", async () => {
    const r = await run("remove");
    expect(r.code, r.out).toBe(0);
    expect(r.left).toEqual([]);
  });

  it.each(["SIGINT", "SIGTERM", "SIGHUP"])(
    "still ends by %s and removes everything",
    async (signal) => {
      const r = await run("wait", signal);
      expect(r.signal, r.out).toBe(signal);
      expect(r.left).toEqual([]);
    },
  );

  // One signal is enough: the handler is the same, and it takes the full
  // removal deadline.
  it("ends by the signal, reports and removes the rest when one cannot be", async () => {
    const r = await run("stuck", "SIGINT");
    expect(r.signal, r.out).toBe("SIGINT");
    expect(r.out).toContain("could not remove");
    expect(r.left).toEqual([expect.stringMatching(/^late-/)]);
  });
});
