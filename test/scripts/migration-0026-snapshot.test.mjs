import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { describe, expect, it } from "vitest";

// T6.60: 0026 is hand-written; the snapshot is kept consistent with schema.ts
// (the drift test runs drizzle-kit generate and expects a no-op).
const read = (f) =>
  JSON.parse(
    readFileSync(
      new URL(`../../migrations/meta/${f}`, import.meta.url),
      "utf8",
    ),
  );

describe("migration 0026_slideshow snapshot (T6.60)", () => {
  const s25 = read("0025_snapshot.json");
  const s26 = read("0026_snapshot.json");

  it("chains to 0025 and adds only galleries.slideshow and its CHECK", () => {
    expect(s26.prevId).toBe(s25.id);
    expect(s26.id).not.toBe(s25.id);
    expect(s26.tables.galleries.columns.slideshow).toMatchObject({
      type: "integer",
      notNull: true,
      default: false,
    });
    const cols = { ...s26.tables.galleries.columns };
    delete cols.slideshow;
    expect(cols).toEqual(s25.tables.galleries.columns);
    const checks = { ...s26.tables.galleries.checkConstraints };
    delete checks.galleries_slideshow_bool_check;
    expect(checks).toEqual(s25.tables.galleries.checkConstraints);
    for (const t of Object.keys(s25.tables).filter((t) => t !== "galleries"))
      expect(s26.tables[t]).toEqual(s25.tables[t]);
  });

  it("is listed in the journal", () => {
    expect(read("_journal.json").entries[26]).toMatchObject({
      idx: 26,
      tag: "0026_slideshow",
    });
  });
});
