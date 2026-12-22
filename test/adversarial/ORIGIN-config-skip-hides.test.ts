import { describe, expect, it } from "vitest";
import { hostConfigProblems } from "../support/wrangler-config";

const base = () => ({
  routes: [
    { pattern: "*.shots.ar/*", zone_name: "shots.ar" },
    { pattern: "app.shots.ar/*", zone_name: "shots.ar" },
    { pattern: "gallery.381studios.ar", custom_domain: true },
    { pattern: "session.381studios.ar", custom_domain: true },
  ],
  vars: {
    STUDIO_NAME: "S",
    PUBLIC_ORIGIN: "https://pato.shots.ar",
    LEGACY_HOSTS: "session.381studios.ar",
    TENANT_BASE_DOMAIN: "shots.ar",
    OAUTH_CALLBACK_ORIGIN: "https://app.shots.ar",
  },
});

describe("ORIGIN: hostConfigProblems skip rule", () => {
  it("PUBLIC_ORIGIN on the OAuth callback host (never a tenant host) is flagged", () => {
    const c = base();
    c.vars.PUBLIC_ORIGIN = "https://app.shots.ar";
    expect(hostConfigProblems(c)).not.toEqual([]);
  });
  it("a stray custom-domain route is still flagged when PUBLIC_ORIGIN is under the base", () => {
    const c = base();
    c.routes.push({ pattern: "stray.example.com", custom_domain: true });
    expect(hostConfigProblems(c)).not.toEqual([]);
  });
  it("a LEGACY host without route is still flagged (control)", () => {
    const c = base();
    c.routes = c.routes.filter((r) => r.pattern !== "session.381studios.ar");
    expect(hostConfigProblems(c)).not.toEqual([]);
  });
});
