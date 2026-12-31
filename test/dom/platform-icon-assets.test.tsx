import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain build script, no types
import { shotsIconFiles } from "../../scripts/make-shots-icons.mjs";

const pub = (p: string) => readFileSync(path.join(process.cwd(), "public", p));
const pngSize = (b: Buffer) => {
  expect(b.subarray(1, 4).toString()).toBe("PNG");
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
};

describe("apex icon: static files", () => {
  it("the SVG is self-contained and square", () => {
    const svg = pub("shots-icon.svg").toString();
    expect(svg).toMatch(/^<svg [^>]*viewBox="0 0 100 100"/);
    expect(svg).not.toMatch(/<script|<image|<text|href=|381 ?studios/i);
  });
  it("the ICO holds 16, 32 and 48px images", () => {
    const ico = pub("shots-icon.ico");
    expect([ico.readUInt16LE(0), ico.readUInt16LE(2)]).toEqual([0, 1]);
    const sizes = Array.from(
      { length: ico.readUInt16LE(4) },
      (_, i) => ico[6 + 16 * i],
    );
    expect(sizes.sort((a, b) => a! - b!)).toEqual([16, 32, 48]);
  });
  it("the touch icon is a 180px PNG", () => {
    expect(pngSize(pub("shots-icon-180.png"))).toEqual([180, 180]);
  });
  it("is the burst artwork: three outlined S's on the dark square", () => {
    const svg = pub("shots-icon.svg").toString();
    expect(svg.match(/<path /g)).toHaveLength(3);
    expect(svg).toContain(
      '<rect width="100" height="100" rx="22" fill="#121212"/>',
    );
  });
  it("every raster file is the current render of the SVG", () => {
    const files = shotsIconFiles(pub("shots-icon.svg").toString()) as Record<
      string,
      Buffer
    >;
    expect(Object.keys(files).sort()).toEqual([
      "shots-icon-180.png",
      "shots-icon.ico",
    ]);
    for (const [name, bytes] of Object.entries(files))
      expect(pub(name).equals(bytes), name).toBe(true);
  });
  it("the touch icon is rendered with square corners (iOS rounds them)", () => {
    const svg = pub("shots-icon.svg").toString();
    const square = svg.replace(' rx="22"', "");
    expect(
      (shotsIconFiles(square) as Record<string, Buffer>)[
        "shots-icon-180.png"
      ]!.equals(pub("shots-icon-180.png")),
    ).toBe(true);
  });
});
