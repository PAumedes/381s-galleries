import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const pub = (p: string) => readFileSync(path.join(process.cwd(), "public", p));
const pngSize = (b: Buffer) => {
  expect(b.subarray(1, 4).toString()).toBe("PNG");
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
};

describe("apex icon: static files", () => {
  it("the SVG is self-contained and square", () => {
    const svg = pub("shots-icon.svg").toString();
    expect(svg).toMatch(/^<svg [^>]*viewBox="0 0 32 32"/);
    expect(svg).not.toMatch(/<script|<image|<text|href=|381/i);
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
});
