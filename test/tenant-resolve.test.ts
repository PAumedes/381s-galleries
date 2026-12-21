import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  NEGATIVE_CACHE_MAX,
  NEGATIVE_TTL_MS,
  POSITIVE_CACHE_MAX,
  POSITIVE_TTL_MS,
  clearTenantCache,
  resolveTenant,
} from "../app/lib/server/tenant-resolve";
import { TENANT_1_ID } from "../app/lib/server/tenant";
import {
  D1_FREE_QUERIES_PER_INVOCATION,
  INVOCATION_SAFETY,
  SLUG_LOADER_D1_QUERIES,
  TENANT_LOOKUP_D1_QUERIES,
} from "../app/lib/server/d1-limits";
import { meterD1 } from "../app/lib/server/d1-meter";
import { migrateDb } from "./support/d1";

const ALICE = "10000000-0000-4000-8000-00000000000a";
const BOB = "10000000-0000-4000-8000-00000000000b";
const base = (over: Partial<Env> = {}): Env =>
  ({ ...env, TENANT_BASE_DOMAIN: "shots.ar", ...over }) as Env;

beforeAll(async () => {
  await migrateDb();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM tenants WHERE id IN (?, ?)").bind(ALICE, BOB),
    env.DB.prepare(
      "INSERT INTO tenants (id, subdomain, name, timezone, locale, max_galleries, custom_host) VALUES (?, 'alice', 'Alice Photo', 'Europe/Madrid', 'en', 7, NULL)",
    ).bind(ALICE),
    env.DB.prepare(
      "INSERT INTO tenants (id, subdomain, name, timezone, locale, max_galleries, custom_host) VALUES (?, 'bob', 'Bob', 'America/Lima', 'es', NULL, 'bob.example.org')",
    ).bind(BOB),
  ]);
});
beforeEach(() => clearTenantCache());

describe("T7.1 resolveTenant: legacy mode (TENANT_BASE_DOMAIN unset)", () => {
  it.each([
    "gallery.381studios.ar",
    "anything.example.com",
    "alice.shots.ar",
    "",
    "bad host_!",
  ])("every host is tenant #1, with no D1 query: %j", async (host) => {
    const m = meterD1(env);
    const r = await resolveTenant(m.env, host);
    expect(r).toMatchObject({ tenant: { id: TENANT_1_ID } });
    expect(m.used()).toBe(0);
  });
  it("takes name and timezone from the env defaults, never secrets", async () => {
    const r = await resolveTenant(
      { ...env, STUDIO_NAME: "Foo", TIMEZONE: "Europe/Madrid" } as Env,
      "x",
    );
    expect(r).toMatchObject({
      tenant: {
        id: TENANT_1_ID,
        name: "Foo",
        timezone: "Europe/Madrid",
        locale: "es",
      },
    });
    expect(JSON.stringify(r)).not.toContain(env.SESSION_SECRET);
  });
  it("a blank TENANT_BASE_DOMAIN is NOT legacy: it fails closed", async () => {
    for (const v of ["", " ", "\t"]) {
      const m = meterD1({ ...env, TENANT_BASE_DOMAIN: v } as Env);
      expect(await resolveTenant(m.env, "alice.shots.ar")).toBe("unknown");
      expect(await resolveTenant(m.env, "gallery.381studios.ar")).toBe(
        "unknown",
      );
      expect(m.used()).toBe(0);
    }
  });
});

describe("T7.1 resolveTenant: multi-tenant mode", () => {
  it("maps a subdomain to its tenant", async () => {
    expect(await resolveTenant(base(), "alice.shots.ar")).toEqual({
      tenant: {
        id: ALICE,
        subdomain: "alice",
        name: "Alice Photo",
        timezone: "Europe/Madrid",
        locale: "en",
        maxGalleries: 7,
        customHost: null,
      },
    });
  });
  it("is case-insensitive and ignores the port", async () => {
    const r = await resolveTenant(base(), "ALICE.Shots.AR:8787");
    expect(r).toMatchObject({ tenant: { id: ALICE } });
  });
  it("custom_host matches exactly, case-insensitively", async () => {
    expect(await resolveTenant(base(), "bob.example.org")).toMatchObject({
      tenant: { id: BOB, customHost: "bob.example.org" },
    });
    expect(await resolveTenant(base(), "BOB.example.org")).toMatchObject({
      tenant: { id: BOB },
    });
  });
  it("seeded tenant #1 answers on its custom host (the current gallery host)", async () => {
    expect(await resolveTenant(base(), "gallery.381studios.ar")).toMatchObject({
      tenant: { id: TENANT_1_ID, subdomain: "studio" },
    });
  });
  it.each([
    "nobody.shots.ar",
    "a.b.shots.ar",
    "alice.shots.ar.evil.com",
    "evilshots.ar",
    "xalice.shots.ar",
    "bob.example.org.evil.com",
    "sub.bob.example.org",
    "unknown.example.net",
    "",
    "alice.shots.ar..",
    "al_ice.shots.ar",
    "аlice.shots.ar",
  ])("unknown: %j", async (h) => {
    expect(await resolveTenant(base(), h)).toBe("unknown");
  });
  it("apex and reserved subdomains never map to a tenant", async () => {
    expect(await resolveTenant(base(), "shots.ar")).toBe("apex");
    for (const r of ["www", "admin", "api", "app", "mail", "static"])
      expect(await resolveTenant(base(), `${r}.shots.ar`)).toBe("reserved");
  });
  it("a reserved subdomain costs no query (and the CHECK keeps such a row out of D1)", async () => {
    const m = meterD1(env);
    expect(
      await resolveTenant(
        { ...m.env, TENANT_BASE_DOMAIN: "shots.ar" } as Env,
        "www.shots.ar",
      ),
    ).toBe("reserved");
    expect(m.used()).toBe(0);
    await expect(
      env.DB.prepare(
        "INSERT INTO tenants (id, subdomain, name, timezone, locale) VALUES ('evil-www', 'www', 'x', 'UTC', 'es')",
      ).run(),
    ).rejects.toThrow();
  });
  it("a custom_host equal to a subdomain-shaped host does not hijack the subdomain", async () => {
    await env.DB.prepare(
      "INSERT INTO tenants (id, subdomain, name, timezone, locale, custom_host) VALUES ('hij', 'hijacker', 'x', 'UTC', 'es', 'alice.shots.ar')",
    ).run();
    clearTenantCache();
    expect(await resolveTenant(base(), "alice.shots.ar")).toMatchObject({
      tenant: { id: ALICE },
    });
    await env.DB.prepare("DELETE FROM tenants WHERE id = 'hij'").run();
  });
  it("X-Forwarded-Host is not an input (the resolver only takes the Host string)", () => {
    expect(resolveTenant.length).toBeLessThanOrEqual(2);
  });
  it("an empty base-domain list (all entries invalid) resolves nothing", async () => {
    expect(
      await resolveTenant(
        base({ TENANT_BASE_DOMAIN: "???" } as never),
        "alice.shots.ar",
      ),
    ).toBe("unknown");
  });
});

describe("T7.1 resolveTenant: D1 cost and cache", () => {
  it("makes at most one D1 query per lookup and none on a cache hit", async () => {
    const m = meterD1(base());
    await resolveTenant(m.env, "alice.shots.ar");
    expect(m.used()).toBe(1);
    await resolveTenant(m.env, "alice.shots.ar");
    await resolveTenant(m.env, "ALICE.shots.ar:1234");
    expect(m.used()).toBe(1);
  });
  it("TENANT_LOOKUP_D1_QUERIES is the measured cold cost and fits the public path budget", async () => {
    const m = meterD1(base());
    await resolveTenant(m.env, "alice.shots.ar");
    expect(m.used()).toBe(TENANT_LOOKUP_D1_QUERIES);
    expect(TENANT_LOOKUP_D1_QUERIES).toBe(1);
    expect(
      SLUG_LOADER_D1_QUERIES + TENANT_LOOKUP_D1_QUERIES,
    ).toBeLessThanOrEqual(D1_FREE_QUERIES_PER_INVOCATION - INVOCATION_SAFETY);
  });
  it("a trailing dot resolves to the same tenant (FQDN form)", async () => {
    expect(await resolveTenant(base(), "alice.shots.ar.")).toMatchObject({
      tenant: { id: ALICE },
    });
    expect(await resolveTenant(base(), "bob.example.org.")).toMatchObject({
      tenant: { id: BOB },
    });
  });
  it("custom host: one query, then cached", async () => {
    const m = meterD1(base());
    await resolveTenant(m.env, "bob.example.org");
    await resolveTenant(m.env, "bob.example.org");
    expect(m.used()).toBe(1);
  });
  it("hosts rejected by shape cost no query", async () => {
    const m = meterD1(base());
    for (const h of [
      "",
      "a b.shots.ar",
      "alice.shots.ar..",
      "аlice.shots.ar",
      "x".repeat(300),
    ])
      await resolveTenant(m.env, h);
    expect(m.used()).toBe(0);
  });
  it("positive results expire after POSITIVE_TTL_MS, negatives after the shorter NEGATIVE_TTL_MS", async () => {
    expect(NEGATIVE_TTL_MS).toBeLessThan(POSITIVE_TTL_MS);
    expect(POSITIVE_TTL_MS).toBeLessThanOrEqual(60_000);
    const m = meterD1(base());
    const t0 = 1_000_000;
    await resolveTenant(m.env, "alice.shots.ar", t0);
    await resolveTenant(m.env, "nobody.shots.ar", t0);
    expect(m.used()).toBe(2);
    await resolveTenant(m.env, "alice.shots.ar", t0 + NEGATIVE_TTL_MS + 1);
    await resolveTenant(m.env, "nobody.shots.ar", t0 + NEGATIVE_TTL_MS + 1);
    expect(m.used()).toBe(3); // only the negative was re-queried
    await resolveTenant(m.env, "alice.shots.ar", t0 + POSITIVE_TTL_MS + 1);
    expect(m.used()).toBe(4);
  });
  it("a new tenant appears after the negative TTL", async () => {
    const t0 = 5_000_000;
    expect(await resolveTenant(base(), "later.shots.ar", t0)).toBe("unknown");
    await env.DB.prepare(
      "INSERT INTO tenants (id, subdomain, name, timezone, locale) VALUES ('later-id', 'later', 'L', 'UTC', 'es')",
    ).run();
    expect(await resolveTenant(base(), "later.shots.ar", t0 + 1)).toBe(
      "unknown",
    );
    expect(
      await resolveTenant(base(), "later.shots.ar", t0 + NEGATIVE_TTL_MS + 1),
    ).toMatchObject({ tenant: { id: "later-id" } });
    await env.DB.prepare("DELETE FROM tenants WHERE id = 'later-id'").run();
  });
  it("random hosts cannot grow memory without bound nor evict positive entries", async () => {
    const m = meterD1(base());
    await resolveTenant(m.env, "alice.shots.ar");
    for (let i = 0; i < NEGATIVE_CACHE_MAX + 50; i++)
      await resolveTenant(m.env, `rnd${i}.shots.ar`);
    expect(m.used()).toBe(1 + NEGATIVE_CACHE_MAX + 50);
    // The positive entry survived the flood.
    await resolveTenant(m.env, "alice.shots.ar");
    expect(m.used()).toBe(1 + NEGATIVE_CACHE_MAX + 50);
    // The oldest negatives were evicted (bounded), the newest are cached.
    await resolveTenant(m.env, `rnd${NEGATIVE_CACHE_MAX + 49}.shots.ar`);
    expect(m.used()).toBe(1 + NEGATIVE_CACHE_MAX + 50);
    await resolveTenant(m.env, "rnd0.shots.ar");
    expect(m.used()).toBe(2 + NEGATIVE_CACHE_MAX + 50);
  });
  it("the positive cache is bounded too", async () => {
    expect(POSITIVE_CACHE_MAX).toBeGreaterThanOrEqual(5);
    expect(POSITIVE_CACHE_MAX).toBeLessThanOrEqual(256);
  });
});

describe("T7.13 resolveTenant: lookup failures and label shape", () => {
  const failing = (over: Partial<Env> = {}): Env =>
    base({
      DB: {
        prepare() {
          throw new Error("D1 unavailable");
        },
      } as unknown as D1Database,
      ...over,
    });
  it("a failed lookup is 'unavailable' and is not cached as a miss", async () => {
    const t0 = Date.now();
    expect(await resolveTenant(failing(), "alice.shots.ar", t0)).toBe(
      "unavailable",
    );
    // The database is back: the very next call finds the tenant (no negative entry).
    expect(await resolveTenant(base(), "alice.shots.ar", t0 + 1)).toMatchObject(
      {
        tenant: { id: ALICE },
      },
    );
  });
  it("a failed lookup serves a stale positive entry instead", async () => {
    const t0 = Date.now();
    await resolveTenant(base(), "alice.shots.ar", t0);
    const late = t0 + POSITIVE_TTL_MS + 1;
    expect(
      await resolveTenant(failing(), "alice.shots.ar", late),
    ).toMatchObject({ tenant: { id: ALICE } });
    // Stale is only a fallback: with the database back, the row is read again.
    const m = meterD1(env);
    await resolveTenant(base({ DB: m.env.DB }), "alice.shots.ar", late + 1);
    expect(m.used()).toBe(TENANT_LOOKUP_D1_QUERIES);
  });
  it("700 distinct long or malformed labels make no query", async () => {
    const m = meterD1(env);
    const e = base({ DB: m.env.DB });
    for (let i = 0; i < 700; i++) {
      // Over 32 characters, or the IDN form (`xx--`) the tenant forms refuse.
      const label = i % 2 ? `${"a".repeat(33)}${i}` : `ab--c${i}`;
      const host = `${label}.shots.ar`;
      expect(await resolveTenant(e, host)).toBe("unknown");
    }
    expect(m.used()).toBe(0);
  });
  it("a valid-shaped unknown label queries once and is negative-cached", async () => {
    const m = meterD1(env);
    const e = base({ DB: m.env.DB });
    expect(await resolveTenant(e, "nobody-here.shots.ar")).toBe("unknown");
    expect(await resolveTenant(e, "nobody-here.shots.ar")).toBe("unknown");
    expect(m.used()).toBe(TENANT_LOOKUP_D1_QUERIES);
  });
  it("a 32-char label is looked up, a 33-char one is not", async () => {
    const m = meterD1(env);
    const e = base({ DB: m.env.DB });
    await resolveTenant(e, `${"a".repeat(32)}.shots.ar`);
    expect(m.used()).toBe(TENANT_LOOKUP_D1_QUERIES);
    await resolveTenant(e, `${"a".repeat(33)}.shots.ar`);
    expect(m.used()).toBe(TENANT_LOOKUP_D1_QUERIES);
  });
});
