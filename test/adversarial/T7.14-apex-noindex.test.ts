import { env as testEnv } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import worker from "../../workers/app";

/**
 * PLAN T7.14: "Apex X-Robots-Tag: noindex unless it is a 200 of exactly / or
 * /privacy with no query string". Replies made by apexResponse (before React
 * Router) return early and never get the header.
 */
const multi = { ...testEnv, TENANT_BASE_DOMAIN: "shots.ar" } as Env;
const ctx = {
  waitUntil: () => undefined,
  passThroughOnException: () => undefined,
} as unknown as ExecutionContext;

describe("T7.14 apex replies made before React Router", () => {
  it.each([
    ["GET", "/admin"],
    ["GET", "/index.html"],
    ["GET", "/nope?lang=en"],
    ["POST", "/"],
  ])(
    "%s %s that is not an indexable 200 says noindex",
    async (method, path) => {
      const res = await worker.fetch!(
        new Request(`https://shots.ar${path}`, { method }) as never,
        multi,
        ctx,
      );
      expect(res.status).toBe(404);
      expect(res.headers.get("X-Robots-Tag")).toBe("noindex");
    },
  );
});
