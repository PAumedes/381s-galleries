import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { describe, expect, it } from "vitest";

// T7.2c: 0030 only adds a trigger (not modelled by drizzle), so its snapshot
// is 0029's with a new id chained to it; the drift test stays clean.
const read = (f) =>
  JSON.parse(
    readFileSync(
      new URL(`../../migrations/meta/${f}`, import.meta.url),
      "utf8",
    ),
  );

describe("migration 0030_client_tenant_move snapshot", () => {
  it("is 0029's schema chained to it", () => {
    const a = read("0029_snapshot.json");
    const b = read("0030_snapshot.json");
    expect(b.prevId).toBe(a.id);
    expect(b.id).not.toBe(a.id);
    const rest = (o) =>
      Object.fromEntries(
        Object.entries(o).filter(([k]) => k !== "id" && k !== "prevId"),
      );
    expect(rest(b)).toEqual(rest(a));
  });
});
