// Child process for temp-cleanup.test.mjs: `node run.mjs <mode>`.
import process from "node:process";
import { setInterval } from "node:timers";
import { launchChrome } from "../../support/chrome.mjs";
import { bundlePage } from "../../support/bundle-page.mjs";

const mode = process.argv[2];
if (mode === "bundle") {
  await bundlePage("test/support/compare-entry.tsx");
} else {
  const { ch } = await launchChrome();
  if (mode === "killed") {
    ch.kill();
  } else if (mode === "throws") {
    throw new Error("boom");
  } else if (mode === "wait") {
    process.stdout.write("ready\n");
    setInterval(() => {}, 1000);
  } else if (mode === "exit") {
    process.exit(0);
  }
}
