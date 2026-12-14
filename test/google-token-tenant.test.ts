import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { TENANT_1_ID } from "../app/lib/constants";
import { encryptSecret } from "../app/lib/server/crypto";
import {
  GoogleAuthError,
  disconnectGoogleFor,
  exchangeCode,
  getTenantAccessToken,
  isGoogleConnectedFor,
} from "../app/lib/server/google-token";
import { SETTINGS_KEYS, getTenantSetting } from "../app/lib/server/settings";
import {
  decryptTenantSecret,
  encryptTenantSecret,
} from "../app/lib/server/token-crypto";
import { migrateDb } from "./support/d1";

/**
 * T7.5: per-tenant key + AAD for the stored tokens, the lazy migration of
 * tenant #1's legacy rows, fail-closed decrypts, and two-tenant isolation of
 * the Google connection.
 */
const T2 = "00000000-0000-4000-8000-000000000002";
const SCOPE = "https://www.googleapis.com/auth/drive.readonly";
const e = {
  ...env,
  GOOGLE_CLIENT_ID: "cid",
  GOOGLE_CLIENT_SECRET: "csecret",
} as Env;
const REDIRECT = "https://gallery.example.com/admin/google/callback";
const R = SETTINGS_KEYS.googleRefreshToken;
const A = SETTINGS_KEYS.googleAccessToken;

const json = (b: object, status = 200) =>
  new Response(JSON.stringify(b), { status });
const grant = (refresh: string, access = `ACCESS-${refresh}`) =>
  vi.fn(async () =>
    json({
      access_token: access,
      refresh_token: refresh,
      expires_in: 3600,
      scope: SCOPE,
    }),
  );
const refreshing = (access: string) =>
  vi.fn(async (_u: RequestInfo | URL, _i?: RequestInit) =>
    json({ access_token: access, expires_in: 3600 }),
  );
const posted = (f: ReturnType<typeof refreshing>, i = 0) =>
  new URLSearchParams(String(f.mock.calls[i][1]?.body));

const put = (t: string, key: string, value: string) =>
  env.DB.prepare(
    "INSERT INTO settings (tenant_id, key, value) VALUES (?1, ?2, ?3) ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value",
  )
    .bind(t, key, value)
    .run();
const raw = async (t: string, key: string) =>
  (
    await env.DB.prepare(
      "SELECT value FROM settings WHERE tenant_id = ?1 AND key = ?2",
    )
      .bind(t, key)
      .first<{ value: string }>()
  )?.value;

beforeAll(async () => {
  await migrateDb();
  await env.DB.prepare(
    "INSERT OR IGNORE INTO tenants (id, subdomain, name, timezone, locale) VALUES (?1, 'dos', 'Dos', 'UTC', 'es')",
  )
    .bind(T2)
    .run();
});
beforeEach(async () => {
  await disconnectGoogleFor(e, TENANT_1_ID);
  await disconnectGoogleFor(e, T2);
});

describe("T7.5 stored tokens use the tenant envelope", () => {
  it("exchangeCode writes v2 rows that only their own tenant opens", async () => {
    await exchangeCode(e, T2, "c", REDIRECT, grant("RT-B"));
    const rt = (await raw(T2, R))!;
    const at = (await raw(T2, A))!;
    expect(rt.startsWith("v2.")).toBe(true);
    expect(at.startsWith("v2.")).toBe(true);
    expect((await decryptTenantSecret(rt, e.TOKEN_KEY, T2, R)).plain).toBe(
      "RT-B",
    );
    await expect(
      decryptTenantSecret(rt, e.TOKEN_KEY, TENANT_1_ID, R),
    ).rejects.toThrow();
  });

  it("a row copied from tenant A into tenant B is never used (fail closed, nothing deleted, no Google call)", async () => {
    await exchangeCode(e, TENANT_1_ID, "c", REDIRECT, grant("RT-A"));
    const stolen = (await raw(TENANT_1_ID, R))!;
    await put(T2, R, stolen);
    const f = refreshing("X");
    const err = await getTenantAccessToken(e, T2, {
      forceRefresh: true,
      fetchImpl: f,
    }).catch((x) => x);
    expect(err).toBeInstanceOf(GoogleAuthError);
    expect(f).not.toHaveBeenCalled();
    expect(await raw(T2, R)).toBe(stolen);
    expect(await raw(TENANT_1_ID, R)).toBe(stolen);
  });

  it("a copied access-token cache is not served to the other tenant", async () => {
    await exchangeCode(e, TENANT_1_ID, "c", REDIRECT, grant("RT-A", "ACC-A"));
    await exchangeCode(e, T2, "c", REDIRECT, grant("RT-B", "ACC-B"));
    await put(T2, A, (await raw(TENANT_1_ID, A))!);
    const f = refreshing("FRESH-B");
    expect(await getTenantAccessToken(e, T2, { fetchImpl: f })).toBe("FRESH-B");
    expect(posted(f).get("refresh_token")).toBe("RT-B");
  });

  it("swapping the refresh and access rows of one tenant is not accepted", async () => {
    await exchangeCode(e, T2, "c", REDIRECT, grant("RT-B", "ACC-B"));
    const rt = (await raw(T2, R))!;
    const at = (await raw(T2, A))!;
    await put(T2, R, at);
    await put(T2, A, rt);
    const f = refreshing("X");
    await expect(
      getTenantAccessToken(e, T2, { forceRefresh: true, fetchImpl: f }),
    ).rejects.toBeInstanceOf(GoogleAuthError);
    expect(f).not.toHaveBeenCalled();
    expect(await raw(T2, R)).toBe(at);
  });
});

describe("T7.5 failed decrypt fails closed and keeps the rows", () => {
  it("a refresh row under another key is not deleted", async () => {
    const other = "q83vEjRWeJq83vEjRWeJq83vEjRWeJq83vEjRWeJq8w=";
    const foreign = await encryptTenantSecret("RT", other, T2, R);
    await put(T2, R, foreign);
    await put(T2, A, "junk");
    const f = refreshing("X");
    await expect(
      getTenantAccessToken(e, T2, { forceRefresh: true, fetchImpl: f }),
    ).rejects.toBeInstanceOf(GoogleAuthError);
    expect(f).not.toHaveBeenCalled();
    expect(await raw(T2, R)).toBe(foreign);
    expect(await raw(T2, A)).toBe("junk");
    expect(await isGoogleConnectedFor(e, T2)).toBe(true);
  });

  it("a malformed refresh row is not deleted either", async () => {
    await put(T2, R, "not-an-envelope");
    await expect(
      getTenantAccessToken(e, T2, {
        forceRefresh: true,
        fetchImpl: refreshing("X"),
      }),
    ).rejects.toBeInstanceOf(GoogleAuthError);
    expect(await raw(T2, R)).toBe("not-an-envelope");
  });

  it("a legacy-envelope row in a tenant other than #1 is refused and kept", async () => {
    const legacy = await encryptSecret("RT-OLD", e.TOKEN_KEY);
    await put(T2, R, legacy);
    const f = refreshing("X");
    await expect(
      getTenantAccessToken(e, T2, { forceRefresh: true, fetchImpl: f }),
    ).rejects.toBeInstanceOf(GoogleAuthError);
    expect(f).not.toHaveBeenCalled();
    expect(await raw(T2, R)).toBe(legacy);
  });

  it("invalid_grant from Google still disconnects (a real revocation), only that tenant", async () => {
    await exchangeCode(e, TENANT_1_ID, "c", REDIRECT, grant("RT-A"));
    await exchangeCode(e, T2, "c", REDIRECT, grant("RT-B"));
    const f = vi.fn(async () => json({ error: "invalid_grant" }, 400));
    await expect(
      getTenantAccessToken(e, T2, { forceRefresh: true, fetchImpl: f }),
    ).rejects.toBeInstanceOf(GoogleAuthError);
    expect(await isGoogleConnectedFor(e, T2)).toBe(false);
    expect(await isGoogleConnectedFor(e, TENANT_1_ID)).toBe(true);
  });
});

describe("T7.5 lazy migration of tenant #1's legacy rows (TOKEN_V2_TENANT1=1; no reconnect at deploy)", () => {
  const ev2 = { ...e, TOKEN_V2_TENANT1: "1" } as Env;
  async function legacyOwner(expiresInMs = 3_600_000) {
    await put(TENANT_1_ID, R, await encryptSecret("RT-OWNER", e.TOKEN_KEY));
    await put(
      TENANT_1_ID,
      A,
      await encryptSecret(
        JSON.stringify({
          token: "ACC-OWNER",
          expiresAt: Date.now() + expiresInMs,
        }),
        e.TOKEN_KEY,
      ),
    );
  }

  it("a valid legacy access cache is served as is, untouched", async () => {
    await legacyOwner();
    const before = await raw(TENANT_1_ID, A);
    const f = refreshing("X");
    expect(await getTenantAccessToken(ev2, TENANT_1_ID, { fetchImpl: f })).toBe(
      "ACC-OWNER",
    );
    expect(f).not.toHaveBeenCalled();
    expect(await raw(TENANT_1_ID, A)).toBe(before);
  });

  it("the next refresh uses the legacy refresh token and re-encrypts BOTH rows as v2", async () => {
    await legacyOwner(-1000);
    const f = refreshing("NEW-ACC");
    expect(await getTenantAccessToken(ev2, TENANT_1_ID, { fetchImpl: f })).toBe(
      "NEW-ACC",
    );
    expect(posted(f).get("refresh_token")).toBe("RT-OWNER");
    const rt = (await raw(TENANT_1_ID, R))!;
    const at = (await raw(TENANT_1_ID, A))!;
    expect(rt.startsWith("v2.")).toBe(true);
    expect(at.startsWith("v2.")).toBe(true);
    expect(await decryptTenantSecret(rt, e.TOKEN_KEY, TENANT_1_ID, R)).toEqual({
      plain: "RT-OWNER",
      legacy: false,
    });
    // and the migrated rows keep working
    const f2 = refreshing("AGAIN");
    expect(
      await getTenantAccessToken(ev2, TENANT_1_ID, {
        forceRefresh: true,
        fetchImpl: f2,
      }),
    ).toBe("AGAIN");
    expect(posted(f2).get("refresh_token")).toBe("RT-OWNER");
  });

  it("a forced refresh migrates too, and the access cache holds the new token", async () => {
    await legacyOwner();
    await getTenantAccessToken(ev2, TENANT_1_ID, {
      forceRefresh: true,
      fetchImpl: refreshing("F1"),
    });
    expect((await raw(TENANT_1_ID, R))!.startsWith("v2.")).toBe(true);
    const f = refreshing("never");
    expect(await getTenantAccessToken(ev2, TENANT_1_ID, { fetchImpl: f })).toBe(
      "F1",
    );
    expect(f).not.toHaveBeenCalled();
  });

  it("a failed refresh (Google 500) leaves the legacy rows exactly as they were", async () => {
    await legacyOwner(-1000);
    const rt = await raw(TENANT_1_ID, R);
    const at = await raw(TENANT_1_ID, A);
    await expect(
      getTenantAccessToken(ev2, TENANT_1_ID, {
        fetchImpl: vi.fn(async () => json({}, 500)),
      }),
    ).rejects.toThrow();
    expect(await raw(TENANT_1_ID, R)).toBe(rt);
    expect(await raw(TENANT_1_ID, A)).toBe(at);
  });

  it("a reconnect during the refresh is not overwritten by the migration", async () => {
    await legacyOwner(-1000);
    const f = vi.fn(async () => {
      await exchangeCode(ev2, TENANT_1_ID, "c", REDIRECT, grant("RT-NEW"));
      return json({ access_token: "STALE", expires_in: 3600 });
    });
    await getTenantAccessToken(ev2, TENANT_1_ID, { fetchImpl: f });
    const rt = (await raw(TENANT_1_ID, R))!;
    expect(
      (await decryptTenantSecret(rt, e.TOKEN_KEY, TENANT_1_ID, R)).plain,
    ).toBe("RT-NEW");
  });

  it("tenant #1's legacy rows never leak into another tenant's connection", async () => {
    await legacyOwner(-1000);
    expect(await isGoogleConnectedFor(e, T2)).toBe(false);
    await expect(
      getTenantAccessToken(ev2, T2, { fetchImpl: refreshing("X") }),
    ).rejects.toBeInstanceOf(GoogleAuthError);
    expect(await getTenantSetting(e, T2, R)).toBeUndefined();
  });
});

describe("T7.5 rollback safety: tenant #1 keeps the legacy envelope unless TOKEN_V2_TENANT1 is '1'", () => {
  const isLegacy = (v?: string) => v !== undefined && v.split(".").length === 2;
  const seedLegacy = async () => {
    await put(TENANT_1_ID, R, await encryptSecret("RT-OWNER", e.TOKEN_KEY));
    await put(
      TENANT_1_ID,
      A,
      await encryptSecret(
        JSON.stringify({ token: "OLD", expiresAt: Date.now() - 1000 }),
        e.TOKEN_KEY,
      ),
    );
  };

  it.each([undefined, "", "0", "true", "11", " 1"])(
    "flag %j: a refresh leaves tenant #1's rows legacy and usable",
    async (flag) => {
      const env2 = { ...e, TOKEN_V2_TENANT1: flag } as Env;
      await seedLegacy();
      const rt = await raw(TENANT_1_ID, R);
      expect(
        await getTenantAccessToken(env2, TENANT_1_ID, {
          fetchImpl: refreshing("NEW"),
        }),
      ).toBe("NEW");
      expect(await raw(TENANT_1_ID, R)).toBe(rt);
      expect(isLegacy(await raw(TENANT_1_ID, A))).toBe(true);
      // still opens with the plain key: the previous release can read it
      const { decryptSecret } = await import("../app/lib/server/crypto");
      expect(
        await decryptSecret((await raw(TENANT_1_ID, A))!, e.TOKEN_KEY),
      ).toContain("NEW");
    },
  );

  it("a reconnect of tenant #1 writes legacy rows by default and v2 with the flag", async () => {
    await exchangeCode(e, TENANT_1_ID, "c", REDIRECT, grant("RT-1"));
    expect(isLegacy(await raw(TENANT_1_ID, R))).toBe(true);
    expect(isLegacy(await raw(TENANT_1_ID, A))).toBe(true);
    await exchangeCode(
      { ...e, TOKEN_V2_TENANT1: "1" } as Env,
      TENANT_1_ID,
      "c",
      REDIRECT,
      grant("RT-2"),
    );
    expect((await raw(TENANT_1_ID, R))!.startsWith("v2.")).toBe(true);
  });

  it("other tenants always write v2, flag or not", async () => {
    await exchangeCode(e, T2, "c", REDIRECT, grant("RT-B"));
    expect((await raw(T2, R))!.startsWith("v2.")).toBe(true);
  });

  it("with the flag later switched off, v2 rows of tenant #1 are still read (no data loss)", async () => {
    const on = { ...e, TOKEN_V2_TENANT1: "1" } as Env;
    await exchangeCode(on, TENANT_1_ID, "c", REDIRECT, grant("RT-1"));
    expect(
      await getTenantAccessToken(e, TENANT_1_ID, {
        forceRefresh: true,
        fetchImpl: refreshing("X"),
      }),
    ).toBe("X");
  });
});

describe("T7.5 two-tenant isolation of the Google connection", () => {
  it("A's tokens are never sent for B, B's refresh lands on B's rows, disconnect of B leaves A", async () => {
    await exchangeCode(e, TENANT_1_ID, "c", REDIRECT, grant("RT-A", "ACC-A"));
    await exchangeCode(e, T2, "c", REDIRECT, grant("RT-B", "ACC-B"));
    const aBefore = [await raw(TENANT_1_ID, R), await raw(TENANT_1_ID, A)];

    const fb = refreshing("NEW-B");
    expect(
      await getTenantAccessToken(e, T2, { forceRefresh: true, fetchImpl: fb }),
    ).toBe("NEW-B");
    expect(posted(fb).get("refresh_token")).toBe("RT-B");
    expect([await raw(TENANT_1_ID, R), await raw(TENANT_1_ID, A)]).toEqual(
      aBefore,
    );

    const fa = refreshing("NEW-A");
    expect(
      await getTenantAccessToken(e, TENANT_1_ID, {
        forceRefresh: true,
        fetchImpl: fa,
      }),
    ).toBe("NEW-A");
    expect(posted(fa).get("refresh_token")).toBe("RT-A");

    await disconnectGoogleFor(e, T2);
    expect(await isGoogleConnectedFor(e, T2)).toBe(false);
    expect(await isGoogleConnectedFor(e, TENANT_1_ID)).toBe(true);
  });

  it("a tenant with no tokens is cleanly 'not connected' while another is connected", async () => {
    await exchangeCode(e, TENANT_1_ID, "c", REDIRECT, grant("RT-A"));
    const f = refreshing("X");
    const err = await getTenantAccessToken(e, T2, { fetchImpl: f }).catch(
      (x) => x,
    );
    expect(err).toBeInstanceOf(GoogleAuthError);
    expect(err.code).toBe("reconnect_required");
    expect(f).not.toHaveBeenCalled();
    expect(await isGoogleConnectedFor(e, T2)).toBe(false);
  });
});
