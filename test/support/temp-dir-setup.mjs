// Vitest setup: a test file that fails or times out still leaves nothing
// behind. "after" hooks run in reverse order, so the file's own run first.
import { afterAll } from "vitest";
import { removeTempDirs } from "./temp-dir.mjs";

afterAll(removeTempDirs);
