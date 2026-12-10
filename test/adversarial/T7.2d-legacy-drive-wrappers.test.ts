import { describe, expect, it } from "vitest";

/**
 * `getDrive(env)` / `getTenantAccessToken(env, TENANT_1_ID)` are tenant-#1 wrappers. Any request
 * route that still calls them serves a request on tenant B's host with tenant
 * A's Google credentials (B's photo ids are fetched with A's token; A's quota
 * and refresh path are used for B's traffic).
 */
describe("T7.2d adversary: request paths on a tenant's host use tenant #1's Drive credentials", () => {
  it("no route or request-path module calls the tenant-#1 getDrive / getTenantAccessToken wrappers", () => {
    const files = {
      ...(import.meta.glob("../../app/routes/*.tsx", {
        query: "?raw",
        import: "default",
        eager: true,
      }) as Record<string, string>),
      ...(import.meta.glob("../../app/lib/server/gallery-route.ts", {
        query: "?raw",
        import: "default",
        eager: true,
      }) as Record<string, string>),
    };
    const offenders = Object.entries(files)
      .filter(([, src]) => /\b(getDrive|getTenantAccessToken)\(/.test(src))
      .map(([f]) => f.replace("../../", ""))
      .sort();
    expect(offenders).toEqual([]);
  });
});
