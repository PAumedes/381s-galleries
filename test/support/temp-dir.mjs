// The only place tests and scripts create temporary directories. Each one is
// removed by removeTempDir, after each test file (temp-dir-setup.mjs), when the
// process exits, or on SIGINT/SIGTERM/SIGHUP.
import process from "node:process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// On globalThis: vitest re-evaluates modules per test file, but the process
// listeners must be installed only once.
const KEY = Symbol.for("381s.temp-dirs");
const REMOVE_TIMEOUT_MS = 5000;
const pause = new Int32Array(new SharedArrayBuffer(4));
const dirs = (globalThis[KEY] ??= install(new Map()));

/**
 * Creates `<base>/<prefix>XXXXXX`. `stop` runs before the removal, to end
 * whatever still writes there; it must be synchronous (exit handlers).
 */
export function makeTempDir(prefix, { stop, base = tmpdir() } = {}) {
  const dir = mkdtempSync(join(base, prefix));
  dirs.set(dir, stop);
  return dir;
}

export function removeTempDir(dir) {
  remove(dirs, dir);
}

export function removeTempDirs() {
  removeAll(dirs);
}

function remove(registry, dir) {
  if (!registry.has(dir)) return;
  stopAndDelete(dir, registry.get(dir));
  registry.delete(dir);
}

// A dying process can still add a file while the directory is being emptied.
// So each attempt starts over: rmSync's `maxRetries` only repeats the last
// rmdir, which can then never succeed.
function stopAndDelete(dir, stop) {
  const deadline = Date.now() + REMOVE_TIMEOUT_MS;
  for (;;) {
    stop?.();
    try {
      return rmSync(dir, { recursive: true, force: true });
    } catch (error) {
      if (Date.now() >= deadline) throw error;
    }
    Atomics.wait(pause, 0, 0, 10);
  }
}

function removeAll(registry) {
  for (const dir of registry.keys()) remove(registry, dir);
}

// For process handlers. Throwing there would skip the other directories and
// turn an exit by signal into an uncaught exception.
function removeAllAndReport(registry) {
  for (const dir of registry.keys()) {
    try {
      remove(registry, dir);
    } catch (error) {
      process.stderr.write(`could not remove ${dir}: ${error.message}\n`);
    }
  }
}

function install(registry) {
  process.on("exit", () => removeAllAndReport(registry));
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.once(signal, () => {
      removeAllAndReport(registry);
      // Nobody else handles it: let it end the process as it normally would.
      if (!process.listenerCount(signal)) process.kill(process.pid, signal);
    });
  }
  return registry;
}
