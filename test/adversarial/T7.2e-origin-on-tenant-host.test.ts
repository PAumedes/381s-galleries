/* eslint-disable @typescript-eslint/no-explicit-any */
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { galleryLoader } from "../../app/lib/server/gallery-route";
import { loader as homeLoader } from "../../app/routes/home";
import { clearCache } from "../support/cache";
import { migrateDb, resetTables } from "../support/d1";
import {
  ORIGIN,
  T2,
  TABLES,
  ctxOf,
  ensureTenantB,
  seedBoth,
} from "../support/tenant-public";

const e = { ...env, DRIVE_MODE: "mock" } as Env;
const B_HOST = "https://dos.381studios.ar";

beforeAll(async () => {
  await migrateDb();
  await env.DB.prepare("DROP INDEX IF EXISTS settings_key_idx").run();
  await env.DB.prepare("DROP INDEX IF EXISTS rate_limits_key_idx").run();
  await ensureTenantB();
});
beforeEach(async () => {
  await resetTables(...TABLES);
  await clearCache();
  await seedBoth();
});

describe("T7.2e adversary: B's pages do not carry tenant #1's public origin", () => {
  it("B's gallery payload origin (og:url / canonical base) is B's host, not PUBLIC_ORIGIN", async () => {
    const req = new Request(`${B_HOST}/solo-b`, {
      headers: { "CF-Connecting-IP": "203.0.113.7" },
    });
    const res = (await galleryLoader(
      { request: req, context: ctxOf(T2) } as never,
      { album: "solo-b" },
      e,
    )) as any;
    const origin = (res.data ?? res).origin;
    expect(origin).toBeTypeOf("string");
    // B's share/OG URL would be PUBLIC_ORIGIN + "/solo-b": tenant #1's host,
    // where "solo-b" is another tenant's (or nobody's) album.
    expect(origin).not.toBe(ORIGIN);
    expect(origin).toBe(B_HOST);
  });

  it("B's home origin is B's host, not PUBLIC_ORIGIN", async () => {
    const res = (await homeLoader({
      request: new Request(`${B_HOST}/`, {
        headers: { "CF-Connecting-IP": "203.0.113.7" },
      }),
      context: ctxOf(T2),
    } as never)) as any;
    expect(res.origin).toBe(B_HOST);
  });
});
