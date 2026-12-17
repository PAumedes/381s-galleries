import { describe, expect, it } from "vitest";
import { validStudioName } from "../../app/lib/server/tenant-brand";
import { parseTimezone } from "../../app/lib/studio-time";

describe("T7.7 adversary: studio name and timezone validation", () => {
  it("a name made only of an invisible-looking symbol (U+2800 braille blank) is refused", () => {
    expect(validStudioName("\u2800")).toBeNull();
    expect(validStudioName("\u2800\u2800\u2800")).toBeNull();
  });

  it("a lone surrogate never reaches storage", () => {
    expect(validStudioName("Foto\uD800") === null).toBe(true);
  });

  it("parseTimezone stores the canonical spelling for zones Intl accepts case-insensitively but supportedValuesOf omits", () => {
    for (const z of ["etc/gmt+5", "asia/calcutta", "america/buenos_aires"]) {
      const out = parseTimezone(z);
      expect(out).not.toBeNull();
      // a stored lowercase spelling leaks into the CSV header and the form
      expect(out).not.toBe(z);
    }
  });
});
