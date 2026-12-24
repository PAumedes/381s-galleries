// Run by temp-cleanup.test.mjs, which signals the vitest process mid-test.
import { it } from "vitest";
import { launchChrome } from "../../support/chrome.mjs";

it("hangs with a browser open", async () => {
  await launchChrome();
  await new Promise(() => {});
});
