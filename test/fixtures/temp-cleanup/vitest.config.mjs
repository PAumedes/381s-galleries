import { existsSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { defineConfig } from "vitest/config";

const root = path.resolve(import.meta.dirname, "../../..");
const setup = path.join(root, "test/support/temp-dir-setup.mjs");

export default defineConfig({
  root,
  test: {
    include: [`test/fixtures/temp-cleanup/${process.env.FIXTURE}.fixture.mjs`],
    environment: "node",
    hookTimeout: 60_000,
    testTimeout: 30_000,
    setupFiles: existsSync(setup) ? [setup] : [],
  },
});
