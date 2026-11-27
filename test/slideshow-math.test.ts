import { describe, expect, it } from "vitest";
import {
  DEFAULT_SLIDESHOW_SECONDS,
  SLIDESHOW_SECONDS,
  firstShowable,
  nextShowable,
} from "../app/components/lightbox/slideshow-math";

/** T6.60: which photos a slideshow shows and in which order (pure). */
const P = (n: number, card: number[] = []) =>
  Array.from({ length: n }, (_, i) => ({
    noPreview: card.includes(i) ? (true as const) : undefined,
  }));

describe("T6.60 slideshow math", () => {
  it("intervals are 3, 5 and 8 seconds, 5 by default", () => {
    expect([...SLIDESHOW_SECONDS]).toEqual([3, 5, 8]);
    expect(DEFAULT_SLIDESHOW_SECONDS).toBe(5);
  });

  it("steps to the next photo and loops at the end", () => {
    expect(nextShowable(P(4), 1, 1)).toBe(2);
    expect(nextShowable(P(4), 3, 1)).toBe(0);
    expect(nextShowable(P(4), 0, -1)).toBe(3);
    expect(nextShowable(P(4), 2, -1)).toBe(1);
  });

  it("skips placeholder cards (TIFF with no preview), also across the loop", () => {
    expect(nextShowable(P(5, [2, 3]), 1, 1)).toBe(4);
    expect(nextShowable(P(5, [4]), 3, 1)).toBe(0);
    expect(nextShowable(P(5, [0, 1]), 2, 1)).toBe(3);
    expect(nextShowable(P(5, [3, 4]), 0, -1)).toBe(2);
  });

  it("has nowhere to go with a single showable photo, or none", () => {
    expect(nextShowable(P(1), 0, 1)).toBeNull();
    expect(nextShowable(P(3, [1, 2]), 0, 1)).toBeNull();
    expect(nextShowable(P(3, [0, 1, 2]), 0, 1)).toBeNull();
    expect(nextShowable([], 0, 1)).toBeNull();
  });

  it("from a placeholder it still finds the next showable one", () => {
    expect(nextShowable(P(3, [1]), 1, 1)).toBe(2);
  });

  it("first showable from an index (the start of a slideshow)", () => {
    expect(firstShowable(P(3), 1)).toBe(1);
    expect(firstShowable(P(4, [1, 2]), 1)).toBe(3);
    expect(firstShowable(P(4, [2, 3]), 2)).toBe(0);
    expect(firstShowable(P(2, [0, 1]), 0)).toBeNull();
    expect(firstShowable([], 0)).toBeNull();
  });

  it("an out-of-range index is clamped, never a crash", () => {
    expect(nextShowable(P(3), 99, 1)).toBe(0);
    expect(nextShowable(P(3), -5, 1)).toBe(1);
    expect(firstShowable(P(3), 99)).toBe(2);
  });
});
