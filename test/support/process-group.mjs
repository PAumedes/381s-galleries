import process from "node:process";
import { readdirSync, readFileSync } from "node:fs";

const pause = new Int32Array(new SharedArrayBuffer(4));

/** True while a non-zombie process of the group exists (Linux /proc). */
function groupAlive(pgid) {
  let pids;
  try {
    pids = readdirSync("/proc");
  } catch {
    return false;
  }
  return pids.some((pid) => {
    if (!/^\d+$/.test(pid)) return false;
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      // After the "(command)": state, parent pid, process group.
      const [state, , group] = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      return Number(group) === pgid && state !== "Z" && state !== "X";
    } catch {
      return false;
    }
  });
}

/** Kills a `detached` child and its descendants, and waits until they are gone. */
export function killGroup(pgid, timeoutMs = 5000) {
  try {
    process.kill(-pgid, "SIGKILL");
  } catch {
    return; // Already gone.
  }
  // Synchronous on purpose: this also runs from "exit" handlers.
  const deadline = Date.now() + timeoutMs;
  while (groupAlive(pgid) && Date.now() < deadline) {
    Atomics.wait(pause, 0, 0, 10);
  }
}
