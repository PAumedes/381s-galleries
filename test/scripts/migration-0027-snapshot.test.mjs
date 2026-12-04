import { readFileSync, readdirSync } from "node:fs";
import { URL } from "node:url";
import { describe, expect, it } from "vitest";

// T6.61: 0027 is hand-written; the snapshot is kept consistent with schema.ts
// (the drift test runs drizzle-kit generate and expects a no-op).
const read = (f) =>
  JSON.parse(
    readFileSync(
      new URL(`../../migrations/meta/${f}`, import.meta.url),
      "utf8",
    ),
  );

describe("migration 0027_client_logo snapshot (T6.61)", () => {
  // The snapshot just before ours (0025, or 0026 once the slideshow migration lands).
  const prev = readdirSync(new URL("../../migrations/meta/", import.meta.url))
    .filter((f) => /^\d{4}_snapshot\.json$/.test(f) && f < "0027")
    .sort()
    .pop();
  const s25 = read(prev);
  const s26 = read("0027_snapshot.json");

  it("chains to the previous snapshot and adds only clients.logo_type and logo_v", () => {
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
    expect(
      read("_journal.json").entries.find((e) => e.tag === "0027_client_logo"),
    ).toMatchObject({
      idx: 27,
      tag: "0027_client_logo",
    });
  });
});
