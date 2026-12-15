import { env } from "cloudflare:workers";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { TENANT_1_ID } from "../app/lib/constants";
import { b64urlEncode, signToken } from "../app/lib/server/crypto";
import {
  handleCallback,
  isOAuthCallbackRequest,
  serveOAuthCallback,
} from "../app/lib/server/google-oauth-callback";
import { handleConnect } from "../app/lib/server/google-oauth-flow";
import { isGoogleConnectedFor } from "../app/lib/server/google-token";
import { verifyOAuthState } from "../app/lib/server/oauth-state";
import workerSrc from "../workers/app.ts?raw";
import { accessEnv, installAccess } from "./support/access-jwt";
import { migrateDb } from "./support/d1";

/**
 * T7.5: ONE fixed OAuth callback host for every tenant. The tenant travels in
 * a signed `state` (never in the Host); the callback checks the nonce in D1,
 * the Access identity against the state's tenant, and sends the browser back
 * to that tenant's own host.
 */
const T1 = TENANT_1_ID;
const T2 = "00000000-0000-4000-8000-0000000000b2";
const T3 = "00000000-0000-4000-8000-0000000000b3"; // never inserted
const OWNER = "Admin@Example.com"; // ADMIN_EMAIL of the test env: admin of tenant #1
const BOB = "bob@b.test"; // admin of tenant 2 only
const CAROL = "carol@b.test"; // also admin of tenant 2
const SCOPE = "https://www.googleapis.com/auth/drive.readonly";
const FIXED = "https://gallery.381studios.ar"; // PUBLIC_ORIGIN: today's callback host
const CB = `${FIXED}/admin/google/callback`;
const B_HOST = "https://dos.shots.ar";
const multi = {
  ...env,
  ...accessEnv,
  DRIVE_MODE: "google",
  GOOGLE_CLIENT_ID: "client-id-123",
  GOOGLE_CLIENT_SECRET: "client-secret-456",
  TENANT_BASE_DOMAIN: "shots.ar",
  PUBLIC_ORIGIN: FIXED,
} as Env;

const run = (s: string, ...b: unknown[]) =>
  env.DB.prepare(s)
    .bind(...b)
    .run();
const rows = async (t: string, like: string) =>
  (
    (await env.DB.prepare(
      "SELECT key FROM settings WHERE tenant_id = ?1 AND key LIKE ?2 ORDER BY key",
    )
      .bind(t, like)
      .all()) as { results: { key: string }[] }
  ).results.map((r) => r.key);

const tokenFetch = (refresh = "REFRESH") =>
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

let access: Awaited<ReturnType<typeof installAccess>>;

beforeAll(async () => {
  await migrateDb();
  await run(
    "INSERT OR IGNORE INTO tenants (id, subdomain, name, timezone, locale) VALUES (?1, 'dos', 'Dos', 'UTC', 'es')",
    T2,
  );
  await run("DELETE FROM tenant_admins WHERE tenant_id = ?1", T2);
  for (const who of [BOB, CAROL])
    await run(
      "INSERT INTO tenant_admins (email, tenant_id) VALUES (?1, ?2)",
      who,
      T2,
    );
});
beforeEach(async () => {
  await run(
    "DELETE FROM settings WHERE key LIKE 'google_%' OR key LIKE 'oauth_state_used:%'",
  );
  access = await installAccess();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Starts the flow as `who` on `host` for the tenant of that host. */
async function connect(
  who: string,
  tenant: string,
  host = B_HOST,
  e: Env = multi,
) {
  const r = await handleConnect(
    await access.as(`${host}/admin/google/connect`, who),
    e,
    tenant,
  );
  const loc = new URL(r.headers.get("Location")!);
  return { r, loc, state: loc.searchParams.get("state")! };
}
const cbReq = (who: string | null, qs: string, host = FIXED) =>
  who
    ? access.as(`${host}/admin/google/callback?${qs}`, who)
    : Promise.resolve(new Request(`${host}/admin/google/callback?${qs}`));
const finish = async (
  who: string | null,
  state: string,
  f = tokenFetch(),
  extra = "code=c",
  e: Env = multi,
) => handleCallback(await cbReq(who, `${extra}&state=${state}`), e, f);

describe("T7.5 connect on a tenant host starts the fixed-host flow", () => {
  it("sends Google to the fixed callback with a signed state naming the tenant, and sets no state cookie", async () => {
    const { r, loc, state } = await connect(BOB, T2);
    expect(r.status).toBe(302);
    expect(loc.host).toBe("accounts.google.com");
    expect(loc.searchParams.get("redirect_uri")).toBe(CB);
    expect(r.headers.get("Set-Cookie")).toBeNull();
    expect(r.headers.get("Cache-Control")).toBe("no-store");
    const s = await verifyOAuthState(multi, state);
    expect(s?.t).toBe(T2);
    expect(typeof s?.n).toBe("string");
    expect(s!.n.length).toBeGreaterThanOrEqual(32);
    // short enough for a URL
    expect(state.length).toBeLessThan(400);
  });

  it("every start has its own nonce", async () => {
    const a = await verifyOAuthState(multi, (await connect(BOB, T2)).state);
    const b = await verifyOAuthState(multi, (await connect(BOB, T2)).state);
    expect(a!.n).not.toBe(b!.n);
  });

  it("OAUTH_CALLBACK_ORIGIN, when set, is the callback host for every tenant", async () => {
    const e = {
      ...multi,
      OAUTH_CALLBACK_ORIGIN: "https://auth.shots.ar",
    } as Env;
    expect(
      (await connect(BOB, T2, B_HOST, e)).loc.searchParams.get("redirect_uri"),
    ).toBe("https://auth.shots.ar/admin/google/callback");
    expect(
      (await connect(OWNER, T1, FIXED, e)).loc.searchParams.get("redirect_uri"),
    ).toBe("https://auth.shots.ar/admin/google/callback");
  });

  it.each([
    "http://auth.shots.ar",
    "https://auth.shots.ar/path",
    "https://u:p@auth.shots.ar",
    "not a url",
    "javascript:alert(1)",
  ])(
    "an unusable OAUTH_CALLBACK_ORIGIN (%s) fails closed with 400, no fallback",
    async (bad) => {
      const e = { ...multi, OAUTH_CALLBACK_ORIGIN: bad } as Env;
      const r = await handleConnect(
        await access.as(`${B_HOST}/admin/google/connect`, BOB),
        e,
        T2,
      );
      expect(r.status).toBe(400);
    },
  );

  it("multi-tenant without any fixed origin fails closed: a tenant host is never the callback", async () => {
    const e = { ...multi, PUBLIC_ORIGIN: undefined } as unknown as Env;
    const r = await handleConnect(
      await access.as(`${B_HOST}/admin/google/connect`, BOB),
      e,
      T2,
    );
    expect(r.status).toBe(400);
  });

  it("legacy mode (no TENANT_BASE_DOMAIN) with neither variable keeps today's request-origin default", async () => {
    const e = {
      ...env,
      DRIVE_MODE: "mock",
      ALLOW_DEV_ADMIN: "1",
      GOOGLE_CLIENT_ID: "c",
      GOOGLE_CLIENT_SECRET: "s",
      PUBLIC_ORIGIN: undefined,
    } as unknown as Env;
    const r = await handleConnect(
      new Request("http://localhost:5173/admin/google/connect"),
      e,
      T1,
    );
    expect(
      new URL(r.headers.get("Location")!).searchParams.get("redirect_uri"),
    ).toBe("http://localhost:5173/admin/google/callback");
  });

  it("a non-admin of the tenant gets 401 and no redirect", async () => {
    const r = await handleConnect(
      await access.as(`${B_HOST}/admin/google/connect`, OWNER),
      multi,
      T2,
    ).catch((x) => x);
    expect(r).toBeInstanceOf(Response);
    expect(r.status).toBe(401);
  });
});

describe("T7.5 the callback on the fixed host", () => {
  it("connects tenant B from the state alone, then sends the browser to B's own host", async () => {
    const { state } = await connect(BOB, T2);
    const f = tokenFetch("RT-B");
    const r = await finish(BOB, state, f);
    expect(r.status).toBe(302);
    expect(r.headers.get("Location")).toBe(`${B_HOST}/admin?google=connected`);
    expect(r.headers.get("Cache-Control")).toBe("no-store");
    expect(r.headers.get("Set-Cookie")).toBeNull();
    const body = new URLSearchParams(String(f.mock.calls[0][1]?.body));
    expect(body.get("redirect_uri")).toBe(CB);
    expect(body.get("code")).toBe("c");
    expect(await isGoogleConnectedFor(multi, T2)).toBe(true);
    expect(await isGoogleConnectedFor(multi, T1)).toBe(false);
    expect(await rows(T1, "google_%")).toEqual([]);
    expect(await rows(T1, "oauth_state_used:%")).toEqual([]);
    expect(await rows(T2, "oauth_state_used:%")).toHaveLength(1);
  });

  it("tenant #1 returns to its configured origin", async () => {
    const { state } = await connect(OWNER, T1, FIXED);
    const r = await finish(OWNER, state);
    expect(r.headers.get("Location")).toBe(`${FIXED}/admin?google=connected`);
    expect(await isGoogleConnectedFor(multi, T1)).toBe(true);
  });

  it("the tenant comes ONLY from the verified state, never the Host or a header", async () => {
    const { state } = await connect(BOB, T2);
    const req = new Request(
      `${FIXED}/admin/google/callback?code=c&state=${state}&tenant=${T1}&t=${T1}`,
      {
        headers: {
          ...Object.fromEntries((await cbReq(BOB, "x")).headers),
          "X-Forwarded-Host": "gallery.381studios.ar",
          "X-Tenant": T1,
        },
      },
    );
    const r = await handleCallback(req, multi, tokenFetch());
    expect(r.headers.get("Location")).toBe(`${B_HOST}/admin?google=connected`);
    expect(await isGoogleConnectedFor(multi, T2)).toBe(true);
    expect(await isGoogleConnectedFor(multi, T1)).toBe(false);
  });

  it("the return URL is never taken from user input", async () => {
    const { state } = await connect(BOB, T2);
    const r = await finish(
      BOB,
      state,
      tokenFetch(),
      "code=c&redirect=https://evil.example&next=//evil.example&return_to=https://evil.example",
    );
    expect(r.headers.get("Location")).toBe(`${B_HOST}/admin?google=connected`);
  });

  it("is single-use: a replay is a 400 and exchanges nothing", async () => {
    const { state } = await connect(BOB, T2);
    expect((await finish(BOB, state)).status).toBe(302);
    const f = tokenFetch("RT-2");
    const again = await finish(BOB, state, f);
    expect(again.status).toBe(400);
    expect(f).not.toHaveBeenCalled();
  });

  it("an expired state is a 400", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { state } = await connect(BOB, T2);
    vi.setSystemTime(Date.now() + 11 * 60 * 1000);
    const f = tokenFetch();
    const r = await finish(BOB, state, f);
    expect(r.status).toBe(400);
    expect(f).not.toHaveBeenCalled();
    expect(await isGoogleConnectedFor(multi, T2)).toBe(false);
  });

  it.each([
    ["missing", ""],
    ["garbage", "state=abc"],
    ["two dots", "state=a.b.c"],
    ["empty", "state="],
  ])("a %s state is a 400 before any exchange", async (_n, qs) => {
    const f = tokenFetch();
    const r = await handleCallback(await cbReq(BOB, `code=c&${qs}`), multi, f);
    expect(r.status).toBe(400);
    expect(f).not.toHaveBeenCalled();
  });

  it("a tampered tenant in the state breaks the signature", async () => {
    const { state } = await connect(OWNER, T1, FIXED);
    const [body, sig] = state.split(".");
    const p = JSON.parse(atob(body.replace(/-/g, "+").replace(/_/g, "/")));
    p.t = T2;
    const forged = `${b64urlEncode(JSON.stringify(p))}.${sig}`;
    const f = tokenFetch();
    const r = await finish(BOB, forged, f);
    expect(r.status).toBe(400);
    expect(f).not.toHaveBeenCalled();
    expect(await isGoogleConnectedFor(multi, T2)).toBe(false);
  });

  it("a token signed with the raw SESSION_SECRET (a session cookie, say) is not a state", async () => {
    const f = tokenFetch();
    for (const payload of [
      { n: "x".repeat(43), t: T2 },
      { state: "x".repeat(43), t: T2 },
      { galleryId: "g", t: T2, unlocked: true },
    ]) {
      const forged = await signToken(payload, multi.SESSION_SECRET, 600);
      expect((await finish(BOB, forged, f)).status).toBe(400);
    }
    expect(f).not.toHaveBeenCalled();
  });

  it("a state naming a tenant that does not exist is a 400, nothing exchanged", async () => {
    const { state } = await connect(OWNER, T1, FIXED);
    // mint the same shape for an unknown tenant with the real key
    const { signOAuthState } = await import("../app/lib/server/oauth-state");
    const unknown = await signOAuthState(multi, { t: T3, a: "x" });
    const f = tokenFetch();
    expect((await finish(OWNER, unknown, f)).status).toBeGreaterThanOrEqual(
      400,
    );
    expect(f).not.toHaveBeenCalled();
    expect(state).toBeTruthy();
  });

  it("an admin of ANOTHER tenant is refused (401) and does not burn the state", async () => {
    const { state } = await connect(BOB, T2);
    const f = tokenFetch();
    const r = await finish(OWNER, state, f).catch((x) => x);
    expect(r).toBeInstanceOf(Response);
    expect(r.status).toBe(401);
    expect(f).not.toHaveBeenCalled();
    expect(await rows(T2, "oauth_state_used:%")).toEqual([]);
    // the real initiator can still finish
    expect((await finish(BOB, state)).status).toBe(302);
    expect(await isGoogleConnectedFor(multi, T2)).toBe(true);
  });

  it("tenant B's admin cannot complete a flow started for tenant #1", async () => {
    const { state } = await connect(OWNER, T1, FIXED);
    const r = await finish(BOB, state).catch((x) => x);
    expect(r.status).toBe(401);
    expect(await isGoogleConnectedFor(multi, T1)).toBe(false);
    expect(await isGoogleConnectedFor(multi, T2)).toBe(false);
  });

  it("an anonymous callback is a 401", async () => {
    const { state } = await connect(BOB, T2);
    const f = tokenFetch();
    const r = await finish(null, state, f).catch((x) => x);
    expect(r.status).toBe(401);
    expect(f).not.toHaveBeenCalled();
  });

  it("another admin of the same tenant cannot finish a flow someone else started (login CSRF)", async () => {
    const { state } = await connect(BOB, T2);
    const f = tokenFetch();
    const r = await finish(CAROL, state, f);
    expect(r.status).toBe(400);
    expect(f).not.toHaveBeenCalled();
    expect(await isGoogleConnectedFor(multi, T2)).toBe(false);
    expect((await finish(BOB, state)).status).toBe(302);
  });

  it("the state carries no email in clear", async () => {
    const { state } = await connect(BOB, T2);
    const body = atob(
      state.split(".")[0].replace(/-/g, "+").replace(/_/g, "/"),
    );
    expect(body).not.toContain("bob");
    expect(state).not.toContain("bob");
  });

  it("Google's error answer returns to the tenant host, exchanges nothing, consumes the state", async () => {
    const { state } = await connect(BOB, T2);
    const f = tokenFetch();
    const r = await handleCallback(
      await cbReq(BOB, `error=access_denied&state=${state}`),
      multi,
      f,
    );
    expect(r.headers.get("Location")).toBe(
      `${B_HOST}/admin?google=error&reason=denied`,
    );
    expect(f).not.toHaveBeenCalled();
    expect((await finish(BOB, state)).status).toBe(400);
  });

  it("a failed exchange returns to the tenant host with a generic reason and stores nothing", async () => {
    const { state } = await connect(BOB, T2);
    const f = vi.fn(async () => new Response("{}", { status: 400 }));
    const r = await finish(BOB, state, f as never);
    expect(r.headers.get("Location")).toBe(
      `${B_HOST}/admin?google=error&reason=exchange`,
    );
    expect(await isGoogleConnectedFor(multi, T2)).toBe(false);
  });

  it("a missing code is a 400", async () => {
    const { state } = await connect(BOB, T2);
    const r = await handleCallback(
      await cbReq(BOB, `state=${state}`),
      multi,
      tokenFetch(),
    );
    expect(r.status).toBe(400);
  });

  it("expired used-markers are pruned for the state's tenant only", async () => {
    await run(
      "INSERT INTO settings (tenant_id, key, value) VALUES (?1, 'oauth_state_used:old', '1'), (?2, 'oauth_state_used:old', '1')",
      T1,
      T2,
    );
    const { state } = await connect(BOB, T2);
    await finish(BOB, state);
    expect(await rows(T1, "oauth_state_used:old")).toHaveLength(1);
    expect(await rows(T2, "oauth_state_used:old")).toHaveLength(0);
  });

  it("answers 404 on a request that is not on the fixed callback host (a tenant host is never a callback)", async () => {
    const { state } = await connect(BOB, T2);
    const f = tokenFetch();
    const r = await handleCallback(
      await cbReq(BOB, `code=c&state=${state}`, B_HOST),
      multi,
      f,
    );
    expect(r.status).toBe(404);
    expect(f).not.toHaveBeenCalled();
    expect(await isGoogleConnectedFor(multi, T2)).toBe(false);
  });
});

describe("T7.5 which requests are the callback (before the tenant gate)", () => {
  const is = (url: string, e: Env = multi, init?: RequestInit) =>
    isOAuthCallbackRequest(new Request(url, init), e);

  it("only GET of the exact path on the fixed origin", () => {
    expect(is(`${FIXED}/admin/google/callback?code=c&state=s`)).toBe(true);
    expect(
      is(`${FIXED}/admin/google/callback`, multi, { method: "POST" }),
    ).toBe(false);
    expect(is(`${FIXED}/admin/google/callback/`)).toBe(false);
    expect(is(`${FIXED}/admin/google/callbackx`)).toBe(false);
    expect(is(`${FIXED}/admin/google/connect`)).toBe(false);
    expect(is(`${B_HOST}/admin/google/callback?code=c`)).toBe(false);
    expect(is(`http://gallery.381studios.ar/admin/google/callback`)).toBe(
      false,
    );
  });

  it("follows OAUTH_CALLBACK_ORIGIN", () => {
    const e = {
      ...multi,
      OAUTH_CALLBACK_ORIGIN: "https://auth.shots.ar",
    } as Env;
    expect(is("https://auth.shots.ar/admin/google/callback", e)).toBe(true);
    expect(is(`${FIXED}/admin/google/callback`, e)).toBe(false);
  });

  it("a Host header or forwarded host never makes a tenant host the callback", () => {
    expect(
      is(`${B_HOST}/admin/google/callback`, multi, {
        headers: {
          Host: "gallery.381studios.ar",
          "X-Forwarded-Host": "gallery.381studios.ar",
        },
      }),
    ).toBe(false);
  });

  it("the worker routes it before the tenant gate", () => {
    const at = workerSrc.indexOf("isOAuthCallbackRequest(request");
    expect(at).toBeGreaterThan(-1);
    expect(at).toBeLessThan(workerSrc.indexOf("gateTenant(request"));
  });

  it("serveOAuthCallback turns a 401 throw into a response with no-store", async () => {
    const r = await serveOAuthCallback(
      new Request(`${FIXED}/admin/google/callback?code=c&state=x`),
      multi,
    );
    expect(r.status).toBe(400);
    const { state } = await connect(BOB, T2);
    const denied = await serveOAuthCallback(
      new Request(`${FIXED}/admin/google/callback?code=c&state=${state}`),
      multi,
    );
    expect(denied.status).toBe(401);
    expect(denied.headers.get("Cache-Control")).toBe("no-store");
  });
});
