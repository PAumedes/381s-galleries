// The only place tests and scripts create temporary directories. Each one is
// removed by removeTempDir, after each test file (temp-dir-setup.mjs), when the
// process exits, on SIGINT/SIGTERM/SIGHUP, or when its IPC parent goes away.
import process from "node:process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// On globalThis: vitest re-evaluates modules per test file, but the process
// listeners must be installed only once.
const KEY = Symbol.for("381s.temp-dirs");
const dirs = (globalThis[KEY] ??= install(new Map()));

/**
 * Creates `<tmpdir>/<prefix>XXXXXX`. `stop` runs before the removal, to end
 * whatever still writes there; it must be synchronous (exit handlers).
 */
export function makeTempDir(prefix, { stop } = {}) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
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
  registry.get(dir)?.();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
  registry.delete(dir);
}

function removeAll(registry) {
  for (const dir of registry.keys()) remove(registry, dir);
}

function install(registry) {
  process.on("exit", () => removeAll(registry));
  // A forked vitest worker whose parent was interrupted gets no signal, only
  // the closed IPC channel.
  if (process.send) process.on("disconnect", () => removeAll(registry));
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.once(signal, () => {
      removeAll(registry);
      // Nobody else handles it: let it end the process as it normally would.
      if (!process.listenerCount(signal)) process.kill(process.pid, signal);
    });
  }
  return registry;
}
