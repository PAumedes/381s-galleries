// Child process for temp-dir-removal.test.mjs: `node late-write.mjs <mode>`.
// Makes two temp directories and writes into the first one just as it is about
// to be removed, as a browser process that has not finished dying does.
import process from "node:process";
import fs from "node:fs";
import path from "node:path";
import { setInterval } from "node:timers";
import { makeTempDir, removeTempDir } from "../../support/temp-dir.mjs";

const mode = process.argv[2];
const dir = makeTempDir("late-");
makeTempDir("other-");
fs.writeFileSync(path.join(dir, "file"), "x");

// Node's recursive removal takes fs.rmdirSync from here when first used. The
// first rmdir of a non-empty directory is what makes it empty it; the write
// goes right after that, before the next rmdir.
const rmdirSync = fs.rmdirSync;
let calls = 0;
fs.rmdirSync = (target, ...rest) => {
  if (String(target) === dir && (++calls === 2 || mode === "stuck")) {
    fs.writeFileSync(path.join(dir, `late-${calls}`), "x");
  }
  return rmdirSync(target, ...rest);
};

if (mode === "remove") {
  removeTempDir(dir);
} else {
  process.stdout.write("ready\n");
  setInterval(() => {}, 1000);
}
