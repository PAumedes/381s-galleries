import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { describe, expect, it } from "vitest";

// 0032 (admin PIN copy) is hand-written; its snapshot is 0031's plus two
// columns, so the next `drizzle-kit generate` sees no drift.
const read = (f) =>
  JSON.parse(
    readFileSync(
      new URL(`../../migrations/meta/${f}`, import.meta.url),
      "utf8",
    ),
  );

describe("migration 0032_pin_copy", () => {
  it("is two additive ALTER TABLE statements and nothing else", () => {
    const sql = readFileSync(
      new URL("../../migrations/0032_pin_copy.sql", import.meta.url),
      "utf8",
    )
      .split("\n")
      .filter((l) => l.trim() && !l.startsWith("-- "))
      .join("\n");
    expect(sql).toBe(
      "ALTER TABLE `galleries` ADD `pin_enc` text;\n--> statement-breakpoint\nALTER TABLE `clients` ADD `pin_enc` text;",
    );
  });

  it("has a snapshot that is 0031 plus exactly those columns, listed in the journal", () => {
    const a = read("0031_snapshot.json");
    const b = read("0032_snapshot.json");
    expect(b.prevId).toBe(a.id);
    expect(b.id).not.toBe(a.id);
    const column = {
      name: "pin_enc",
      type: "text",
      primaryKey: false,
      notNull: false,
      autoincrement: false,
    };
    for (const t of ["galleries", "clients"]) {
      expect(b.tables[t].columns.pin_enc).toEqual(column);
      delete b.tables[t].columns.pin_enc;
    }
    expect(b.tables).toEqual(a.tables);
    expect(read("_journal.json").entries.at(-1)).toMatchObject({
      idx: 32,
      tag: "0032_pin_copy",
    });
  });
});
