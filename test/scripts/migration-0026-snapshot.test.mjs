import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { describe, expect, it } from "vitest";

// T6.61: 0026 is hand-written; the snapshot is kept consistent with schema.ts
// (the drift test runs drizzle-kit generate and expects a no-op).
const read = (f) =>
  JSON.parse(
    readFileSync(
      new URL(`../../migrations/meta/${f}`, import.meta.url),
      "utf8",
    ),
  );

describe("migration 0026_client_logo snapshot (T6.61)", () => {
  const s25 = read("0025_snapshot.json");
  const s26 = read("0026_snapshot.json");

  it("chains to 0025 and adds only clients.logo_type and logo_v", () => {
    expect(s26.prevId).toBe(s25.id);
    expect(s26.id).not.toBe(s25.id);
    for (const c of ["logo_type", "logo_v"])
      expect(s26.tables.clients.columns[c]).toMatchObject({
        name: c,
        type: "text",
        primaryKey: false,
        notNull: false,
      });
    const without = (o, ...keys) =>
      Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));
    expect(without(s26.tables.clients.columns, "logo_type", "logo_v")).toEqual(
      s25.tables.clients.columns,
    );
    expect(without(s26.tables, "clients")).toEqual(
      without(s25.tables, "clients"),
    );
  });

  it("is listed in the journal", () => {
    expect(read("_journal.json").entries[26]).toMatchObject({
      idx: 26,
      tag: "0026_client_logo",
    });
  });
});
