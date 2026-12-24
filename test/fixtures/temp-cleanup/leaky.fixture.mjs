// Run by temp-cleanup.test.mjs in a child vitest: every way a test can leave
// a browser and a page behind. Failures here are the point.
import { beforeAll, it } from "vitest";
import { launchChrome } from "../../support/chrome.mjs";
import { bundlePage } from "../../support/bundle-page.mjs";

beforeAll(async () => {
  await bundlePage("test/support/compare-entry.tsx");
});
it("fails with a browser open", async () => {
  await launchChrome();
  throw new Error("boom");
});
it("times out with a browser open", async () => {
  await launchChrome();
  await new Promise(() => {});
}, 5_000);
