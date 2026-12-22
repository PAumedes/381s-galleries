import { describe, expect, it } from "vitest";
import { en } from "../../app/i18n/en";
import { es } from "../../app/i18n/es";

// handleSetApproval answers 404 (and the lightbox has no button) unless the
// gallery has the option on, which the same help says most galleries leave off.
describe.each([
  ["es", es, /prendid|activad|con (esta|la) opción|versiones/i],
  ["en", en, /turned on|with (this|the) option|when .* on\b|versions/i],
])("approvals help (%s)", (_l, dict, needs) => {
  it("says approving only exists with the option on", () => {
    const d = dict as Record<string, string>;
    expect(
      `${d["admin.help.versions-approvals.q"]} ${d["admin.help.versions-approvals.a"]}`,
    ).toMatch(needs);
  });
});
