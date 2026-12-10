import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { TENANT_1_ID } from "../app/lib/constants";
import { signToken } from "../app/lib/server/crypto";
import {
  handleCallback,
  handleConnect,
} from "../app/lib/server/google-oauth-flow";
import { isGoogleConnectedFor } from "../app/lib/server/google-token";
import connectRoute from "../app/routes/admin.google.connect.tsx?raw";
import callbackRoute from "../app/routes/admin.google.callback.tsx?raw";
import { migrateDb, resetTables } from "./support/d1";

/**
 * T7.2d adversary round: the OAuth state names the tenant that started the
 * flow, so a callback on another tenant is rejected before any token is
 * exchanged or stored, and the tokens land in the callback tenant's own rows.
 */
const T1 = TENANT_1_ID;
const T2 = "00000000-0000-4000-8000-000000000002";
const ORIGIN = "http://localhost:5173";
const SCOPE = "https://www.googleapis.com/auth/drive.readonly";
const e = {
  ...env,
  GOOGLE_CLIENT_ID: "client-id-123",
  GOOGLE_CLIENT_SECRET: "client-secret-456",
  DRIVE_MODE: "mock",
  ALLOW_DEV_ADMIN: "1",
  PUBLIC_ORIGIN: ORIGIN,
} as Env;

const run = (s: string, ...b: unknown[]) =>
  env.DB.prepare(s)
    .bind(...b)
    .run();
const all = async (s: string, ...b: unknown[]) =>
  (
    await env.DB.prepare(s)
      .bind(...b)
      .all()
  ).results;
const rows = (t: string, like: string) =>
  all(
    "SELECT key FROM settings WHERE tenant_id = ?1 AND key LIKE ?2 ORDER BY key",
    t,
    like,
  ) as Promise<{ key: string }[]>;

const tokenFetch = (refresh: string) =>
  vi.fn(
    async (_u: RequestInfo | URL, _i?: RequestInit) =>
      new Response(
        JSON.stringify({
          access_token: `ACCESS-${refresh}`,
          refresh_token: refresh,
          expires_in: 3600,
          scope: SCOPE,
        }),
      ),
  );

const req = (path: string, cookie?: string) =>
  new Request(`${ORIGIN}${path}`, {
    headers: cookie ? { Cookie: cookie } : {},
  });

/** Starts the flow on `tenant`: the state param and the cookie the browser keeps. */
async function connect(tenant: string) {
  const r = await handleConnect(req("/admin/google/connect"), e, tenant);
  const state = new URL(r.headers.get("Location")!).searchParams.get("state")!;
  const cookie = r.headers.get("Set-Cookie")!.split(";")[0];
  return { state, cookie };
}
const callback = (
  tenant: string,
  state: string,
  cookie: string,
  f = tokenFetch("R"),
) =>
  handleCallback(
    req(`/admin/google/callback?code=c&state=${state}`, cookie),
    e,
    tenant,
    f,
  );

beforeAll(async () => {
  await migrateDb();
  await run("DROP INDEX IF EXISTS settings_key_idx");
  await run("DROP INDEX IF EXISTS rate_limits_key_idx");
  await run(
    "INSERT OR IGNORE INTO tenants (id, subdomain, name, timezone, locale) VALUES (?1, 'dos', 'Dos', 'UTC', 'es')",
    T2,
  );
});
beforeEach(async () => {
  await resetTables("settings");
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("T7.2d OAuth flow carries its tenant", () => {
  it("tokens land in the callback tenant's rows and nowhere else", async () => {
    const { state, cookie } = await connect(T2);
    const r = await callback(T2, state, cookie, tokenFetch("REFRESH-B"));
    expect(r.headers.get("Location")).toBe("/admin?google=connected");
    expect(await isGoogleConnectedFor(e, T2)).toBe(true);
    expect(await isGoogleConnectedFor(e, T1)).toBe(false);
    expect(await rows(T1, "google_%")).toEqual([]);
    expect((await rows(T2, "google_%")).map((x) => x.key)).toEqual([
      "google_access_token",
      "google_refresh_token",
    ]);
  });

  it("each tenant connects with its own refresh token", async () => {
    const a = await connect(T1);
    await callback(T1, a.state, a.cookie, tokenFetch("REFRESH-A"));
    const b = await connect(T2);
    await callback(T2, b.state, b.cookie, tokenFetch("REFRESH-B"));
    const val = async (t: string) =>
      (
        (await all(
          "SELECT value FROM settings WHERE tenant_id = ?1 AND key = 'google_refresh_token'",
          t,
        )) as { value: string }[]
      )[0].value;
    expect(await val(T1)).not.toBe(await val(T2));
  });

  it("a state minted for A is rejected on B before any exchange, and writes nothing", async () => {
    const { state, cookie } = await connect(T1);
    const f = tokenFetch("R");
    const r = await callback(T2, state, cookie, f);
    expect(r.status).toBe(400);
    expect(f).not.toHaveBeenCalled();
    expect(await rows(T2, "%")).toEqual([]);
    expect(await rows(T1, "google_%")).toEqual([]);
    // ... and the rejection did not burn A's state: A can still finish.
    const ok = await callback(T1, state, cookie);
    expect(ok.headers.get("Location")).toBe("/admin?google=connected");
  });

  it("a state minted for B is rejected on A", async () => {
    const { state, cookie } = await connect(T2);
    const r = await callback(T1, state, cookie);
    expect(r.status).toBe(400);
    expect(await isGoogleConnectedFor(e, T1)).toBe(false);
  });

  it("a cookie signed without a tenant is rejected (old cookies do not work)", async () => {
    const token = await signToken({ state: "s1" }, e.SESSION_SECRET, 600);
    const r = await callback(T1, "s1", `g_oauth_state=${token}`);
    expect(r.status).toBe(400);
  });

  it("a tampered tenant in the cookie breaks its signature", async () => {
    const { state, cookie } = await connect(T1);
    const [body, sig] = cookie.replace("g_oauth_state=", "").split(".");
    const payload = JSON.parse(
      atob(body.replace(/-/g, "+").replace(/_/g, "/")),
    );
    payload.t = T2;
    const forged = btoa(JSON.stringify(payload))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    const tampered = `${forged}.${sig}`;
    const r = await callback(T2, state, `g_oauth_state=${tampered}`);
    expect(r.status).toBe(400);
    expect(await isGoogleConnectedFor(e, T2)).toBe(false);
  });

  it("a cookie signed for another tenant with a fresh signature is still not accepted by B", async () => {
    const token = await signToken(
      { state: "s2", t: T1 },
      e.SESSION_SECRET,
      600,
    );
    expect((await callback(T2, "s2", `g_oauth_state=${token}`)).status).toBe(
      400,
    );
  });

  it("the state is single-use per tenant, and the used marker is that tenant's row", async () => {
    const { state, cookie } = await connect(T2);
    expect((await callback(T2, state, cookie)).status).toBe(302);
    expect((await rows(T2, "oauth_state_used:%")).length).toBe(1);
    expect(await rows(T1, "oauth_state_used:%")).toEqual([]);
    expect((await callback(T2, state, cookie)).status).toBe(400);
  });

  it("expired used-markers are pruned for the callback tenant only", async () => {
    await run(
      "INSERT INTO settings (tenant_id, key, value) VALUES (?1, 'oauth_state_used:old', '1')",
      T1,
    );
    await run(
      "INSERT INTO settings (tenant_id, key, value) VALUES (?1, 'oauth_state_used:old', '1')",
      T2,
    );
    const { state, cookie } = await connect(T2);
    await callback(T2, state, cookie);
    expect((await rows(T1, "oauth_state_used:old")).length).toBe(1);
    expect((await rows(T2, "oauth_state_used:old")).length).toBe(0);
  });

  it("both routes hand the Host's tenant to the flow", () => {
    for (const src of [connectRoute, callbackRoute]) {
      expect(src).toMatch(/context\.get\(tenantContext\)\.id/);
      expect(src).not.toMatch(/TENANT_1_ID|00000000-0000-4000/);
    }
  });
});
