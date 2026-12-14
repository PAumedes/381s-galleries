import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { TENANT_1_ID } from "../app/lib/constants";
import { encryptSecret } from "../app/lib/server/crypto";
import {
  decryptTenantSecret,
  encryptTenantSecret,
} from "../app/lib/server/token-crypto";

/**
 * T7.5: stored Google tokens are encrypted with a key derived (HKDF) from
 * TOKEN_KEY and the tenant id, with the tenant (and the setting) bound as AAD.
 * Tenant #1's rows written before T7.5 (plain TOKEN_KEY, no AAD) stay readable
 * for tenant #1 only.
 */
const T2 = "00000000-0000-4000-8000-000000000002";
const T3 = "00000000-0000-4000-8000-000000000003";
const KEY = env.TOKEN_KEY;
const OTHER_KEY = "q83vEjRWeJq83vEjRWeJq83vEjRWeJq83vEjRWeJq8w=";
const P = "google_refresh_token";

describe("T7.5 token-crypto: versioned, tenant-bound envelope", () => {
  it("round-trips and uses the v2 envelope", async () => {
    const ct = await encryptTenantSecret("secret-A", KEY, T2, P);
    expect(ct.startsWith("v2.")).toBe(true);
    expect(ct.split(".")).toHaveLength(3);
    expect(ct).not.toContain("secret-A");
    expect(await decryptTenantSecret(ct, KEY, T2, P)).toEqual({
      plain: "secret-A",
      legacy: false,
    });
  });

  it("uses a fresh IV every time", async () => {
    const a = await encryptTenantSecret("x", KEY, T2, P);
    const b = await encryptTenantSecret("x", KEY, T2, P);
    expect(a).not.toBe(b);
  });

  it("a ciphertext copied to another tenant does not decrypt (key and AAD differ)", async () => {
    const ct = await encryptTenantSecret("secret-A", KEY, T2, P);
    await expect(decryptTenantSecret(ct, KEY, T3, P)).rejects.toThrow();
    await expect(
      decryptTenantSecret(ct, KEY, TENANT_1_ID, P),
    ).rejects.toThrow();
  });

  it("a ciphertext moved to another setting of the same tenant does not decrypt", async () => {
    const ct = await encryptTenantSecret("secret-A", KEY, T2, P);
    await expect(
      decryptTenantSecret(ct, KEY, T2, "google_access_token"),
    ).rejects.toThrow();
  });

  it("another TOKEN_KEY does not decrypt", async () => {
    const ct = await encryptTenantSecret("secret-A", KEY, T2, P);
    await expect(decryptTenantSecret(ct, OTHER_KEY, T2, P)).rejects.toThrow();
  });

  it("the derived key is not the plain TOKEN_KEY: a v2 body is not a legacy body", async () => {
    const ct = await encryptTenantSecret("secret-A", KEY, TENANT_1_ID, P);
    const [, iv, body] = ct.split(".");
    // Re-labelled as a legacy envelope it must not open with the plain key.
    await expect(
      decryptTenantSecret(`${iv}.${body}`, KEY, TENANT_1_ID, P),
    ).rejects.toThrow();
  });

  it("tampering with IV, body or version fails", async () => {
    const ct = await encryptTenantSecret("secret-A", KEY, T2, P);
    const [v, iv, body] = ct.split(".");
    const flip = (s: string) => (s[0] === "A" ? "B" : "A") + s.slice(1);
    await expect(
      decryptTenantSecret(`${v}.${flip(iv)}.${body}`, KEY, T2, P),
    ).rejects.toThrow();
    await expect(
      decryptTenantSecret(`${v}.${iv}.${flip(body)}`, KEY, T2, P),
    ).rejects.toThrow();
    await expect(
      decryptTenantSecret(`v3.${iv}.${body}`, KEY, T2, P),
    ).rejects.toThrow();
  });

  it.each(["", "v2", "v2.a", "v2.a.b.c", "a.b.c", "v2..", ".", "a.b.c.d"])(
    "malformed envelope %j fails",
    async (bad) => {
      await expect(decryptTenantSecret(bad, KEY, T2, P)).rejects.toThrow();
      await expect(
        decryptTenantSecret(bad, KEY, TENANT_1_ID, P),
      ).rejects.toThrow();
    },
  );

  it("a blank tenant id is refused on both sides", async () => {
    await expect(encryptTenantSecret("x", KEY, "", P)).rejects.toThrow();
    await expect(encryptTenantSecret("x", KEY, "  ", P)).rejects.toThrow();
    const ct = await encryptTenantSecret("x", KEY, T2, P);
    await expect(decryptTenantSecret(ct, KEY, "", P)).rejects.toThrow();
  });

  it("a bad TOKEN_KEY is a config error, not a decrypt failure", async () => {
    await expect(encryptTenantSecret("x", "short", T2, P)).rejects.toThrow(
      /TOKEN_KEY/,
    );
  });
});

describe("T7.5 token-crypto: legacy envelope (tenant #1 only)", () => {
  it("tenant #1 reads a legacy value and is told it is legacy", async () => {
    const legacy = await encryptSecret("old-secret", KEY);
    expect(await decryptTenantSecret(legacy, KEY, TENANT_1_ID, P)).toEqual({
      plain: "old-secret",
      legacy: true,
    });
  });

  it("no other tenant ever reads a legacy value", async () => {
    const legacy = await encryptSecret("old-secret", KEY);
    await expect(decryptTenantSecret(legacy, KEY, T2, P)).rejects.toThrow();
    await expect(decryptTenantSecret(legacy, KEY, T3, P)).rejects.toThrow();
  });

  it("the legacy path is not a bypass of the wrong key", async () => {
    const legacy = await encryptSecret("old-secret", OTHER_KEY);
    await expect(
      decryptTenantSecret(legacy, KEY, TENANT_1_ID, P),
    ).rejects.toThrow();
  });
});
