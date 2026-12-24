// Vitest setup: a test file that fails or times out still leaves nothing
// behind. "after" hooks run in reverse order, so the file's own run first.
import process from "node:process";
import { afterAll } from "vitest";
import { removeTempDirs } from "./temp-dir.mjs";

afterAll(removeTempDirs);

// A forked worker whose vitest parent was interrupted gets no signal, only the
// closed IPC channel. Listened to here and not in temp-dir.mjs, because a
// listener keeps the channel open: vitest does anyway, other scripts must exit.
const LISTENING = Symbol.for("381s.temp-dirs.disconnect");
if (process.send && !globalThis[LISTENING]) {
  globalThis[LISTENING] = true;
  process.on("disconnect", removeTempDirs);
}
