import { describe, expect, it } from "vitest";
import { classifyHost } from "../../app/lib/server/tenant-host";
import { readFileSync } from "node:fs";

describe("T7.1 adversarial: host classification", () => {
  it("overlapping base domains: a deeper base is still honoured regardless of order", () => {
    // base list "shots.ar,a.shots.ar": x.a.shots.ar is a tenant label of a.shots.ar
    expect(classifyHost("x.a.shots.ar", ["shots.ar", "a.shots.ar"])).toEqual({
      kind: "label",
      label: "x",
    });
  });
  it("cardData must not default the tenant id to tenant #1 (omitting it is fail-open)", () => {
    const src = readFileSync("app/routes/admin.g.$id.card.tsx", "utf8");
    expect(src).not.toMatch(/tenantId:\s*string\s*=\s*TENANT_1_ID/);
  });
});
