import process from "node:process";
import { readdirSync, readFileSync } from "node:fs";

const pause = new Int32Array(new SharedArrayBuffer(4));

/**
 * Pids with `=<dir>` on their command line: Chrome and all its helpers name the
 * profile that way. Zombies have no command line. Linux only (/proc).
 */
function usersOf(dir) {
  let pids;
  try {
    pids = readdirSync("/proc");
  } catch {
    return [];
  }
  return pids.filter((pid) => {
    if (!/^\d+$/.test(pid)) return false;
    try {
      return readFileSync(`/proc/${pid}/cmdline`, "utf8").includes(`=${dir}`);
    } catch {
      return false;
    }
  });
}

/** Kills the processes using `dir` and waits until they are gone. */
export function killUsersOf(dir, timeoutMs = 5000) {
  // Synchronous on purpose: this also runs from "exit" handlers.
  const deadline = Date.now() + timeoutMs;
  let pids;
  while ((pids = usersOf(dir)).length && Date.now() < deadline) {
    for (const pid of pids) {
      try {
        process.kill(Number(pid), "SIGKILL");
      } catch {
        // Already gone.
      }
    }
    Atomics.wait(pause, 0, 0, 10);
  }
}
