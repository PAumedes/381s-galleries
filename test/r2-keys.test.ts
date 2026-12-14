import { describe, expect, it } from "vitest";
import { TENANT_1_ID as T1 } from "../app/lib/constants";
import {
  entriesPerDeleteCall,
  entryKeys,
  hasLegacyKeys,
  photoKey,
  readKeys,
  tenantKey,
  tenantPrefix,
} from "../app/lib/server/r2-keys";

/** T7.3: every R2 key of a tenant lives under `t/<tenantId>/`; only tenant #1 has legacy keys. */
const T2 = "00000000-0000-4000-8000-000000000002";
const P = "11111111-1111-4111-8111-111111111111";

describe("T7.3 r2-keys: prefix and validation", () => {
  it("is t/<uuid>/ for a uuid-shaped tenant id", () => {
    expect(tenantPrefix(T2)).toBe(`t/${T2}/`);
    expect(tenantPrefix(T1)).toBe(`t/${T1}/`);
  });

  it.each([
    "",
    "   ",
    "..",
    "../x",
    "a/b",
    `${T2}/..`,
    `${T2}/`,
    `/${T2}`,
    "AAAAAAAA-0000-4000-8000-00000000000A",
    `${T2}\n`,
    "t",
    "00000000-0000-4000-8000-00000000000",
    `${T2}0`,
    undefined,
    null,
    42,
  ])("refuses %j before any key is built", (bad) => {
    expect(() => tenantPrefix(bad as never)).toThrow();
    expect(() => tenantKey(bad as never, "x/thumb")).toThrow();
    expect(() => readKeys(bad as never, "x/thumb")).toThrow();
    expect(() => entryKeys(bad as never, P)).toThrow();
    expect(() => hasLegacyKeys(bad as never)).toThrow();
  });
});

describe("T7.3 r2-keys: keys", () => {
  it("photo keys carry the version and the tenant prefix", () => {
    expect(photoKey(T2, { id: P }, "thumb")).toBe(`t/${T2}/${P}/thumb`);
    expect(photoKey(T2, { id: P, version: 1 }, "view-sm")).toBe(
      `t/${T2}/${P}/view-sm`,
    );
    expect(photoKey(T2, { id: P, version: 3 }, "view-lg")).toBe(
      `t/${T2}/${P}/v3/view-lg`,
    );
  });

  it("read keys: the new key first, then the legacy key for tenant #1 ONLY", () => {
    expect(readKeys(T1, `${P}/thumb`)).toEqual([
      `t/${T1}/${P}/thumb`,
      `${P}/thumb`,
    ]);
    expect(readKeys(T2, `${P}/thumb`)).toEqual([`t/${T2}/${P}/thumb`]);
    expect(hasLegacyKeys(T1)).toBe(true);
    expect(hasLegacyKeys(T2)).toBe(false);
  });

  it("entry keys (deletes) cover every variant, legacy ones for tenant #1 only", () => {
    expect(entryKeys(T2, P)).toEqual([
      `t/${T2}/${P}/thumb`,
      `t/${T2}/${P}/view-sm`,
      `t/${T2}/${P}/view-lg`,
    ]);
    expect(entryKeys(T1, `${P}/v2`).sort()).toEqual(
      [
        `t/${T1}/${P}/v2/thumb`,
        `t/${T1}/${P}/v2/view-sm`,
        `t/${T1}/${P}/v2/view-lg`,
        `${P}/v2/thumb`,
        `${P}/v2/view-sm`,
        `${P}/v2/view-lg`,
      ].sort(),
    );
  });

  it("an R2 delete call never carries more than 1000 keys", () => {
    for (const t of [T1, T2]) {
      const per = entriesPerDeleteCall(t);
      expect(per).toBeGreaterThan(0);
      expect(entryKeys(t, P).length * per).toBeLessThanOrEqual(1000);
    }
    expect(entriesPerDeleteCall(T2)).toBe(333);
    expect(entriesPerDeleteCall(T1)).toBe(166);
  });

  it("a name that could climb out of the prefix is refused", () => {
    for (const bad of ["../x", "a/../b", "/x", "t/other/x", ""])
      expect(() => tenantKey(T2, bad)).toThrow();
  });
});
