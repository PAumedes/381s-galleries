import { describe, expect, it } from "vitest";
import { tenantScopeViolation } from "../../app/lib/server/tenant-db";

// The SQL guard is the only mechanical check that a forTenant statement names
// its tenant. Each statement below touches tenant data WITHOUT scoping it and
// must be rejected.
describe("T7.2z adversary: tenantScopeViolation bypasses (tenant wrapper)", () => {
  it.each([
    [
      "tenant_id only in a line comment",
      "SELECT * FROM photos WHERE id = ?1 -- tenant_id = ?2",
    ],
    [
      "tenant_id only in a block comment",
      "SELECT * FROM photos WHERE id = ?1 /* tenant_id = ?2 */",
    ],
    [
      "tenant_id only in a string literal",
      "SELECT * FROM photos WHERE base_name = 'tenant_id = x'",
    ],
    [
      "OR tenant_id = ?",
      "SELECT * FROM photos WHERE id = ?1 OR tenant_id = ?2",
    ],
    [
      "tenant_id = tenant_id (tautology)",
      "SELECT * FROM photos WHERE id = ?1 AND tenant_id = tenant_id",
    ],
    [
      "predicate only on another table of the statement",
      "SELECT s.value FROM settings s WHERE s.key = ?1 AND EXISTS (SELECT 1 FROM galleries WHERE tenant_id = ?2)",
    ],
    [
      "UPDATE SET tenant_id = counts as a predicate (moves a row between tenants)",
      "UPDATE photos SET tenant_id = ?1 WHERE id = ?2",
    ],
    [
      "comma join hides the unscoped table",
      "SELECT * FROM galleries g, settings s WHERE g.tenant_id = ?1",
    ],
    [
      "schema-qualified table name",
      "SELECT * FROM main.settings WHERE key = ?1",
    ],
    ["bracket-quoted table name", "SELECT * FROM [settings] WHERE key = ?1"],
    ["parenthesised table name", "SELECT * FROM (settings) WHERE key = ?1"],
  ])("%s", (_n, sql) => {
    expect(tenantScopeViolation(sql), sql).not.toBeNull();
  });
});

describe("T7.2z adversary: forPlatform escapes", () => {
  it.each([
    ["comma join reads tenant data", "SELECT * FROM tenants t, photos p", []],
    [
      "comma join reads settings (Google tokens) of every tenant",
      "SELECT * FROM tenants, settings",
      [],
    ],
    ["schema-qualified read", "SELECT * FROM main.settings", []],
    [
      "crossTenantRead is read-only, but WITH ... DELETE passes as a read",
      "WITH x AS (SELECT 1) DELETE FROM photos",
      ["photos"],
    ],
    [
      "crossTenantRead is read-only, but WITH ... UPDATE passes as a read",
      "WITH x AS (SELECT 1) UPDATE photos SET width = 1",
      ["photos"],
    ],
  ])("%s", (_n, sql, allowed) => {
    expect(tenantScopeViolation(sql, allowed), sql).not.toBeNull();
  });
});
