import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { TENANT_1_ID } from "../../app/lib/constants";
import { handleCallback } from "../../app/lib/server/google-oauth-callback";
import { handleConnect } from "../../app/lib/server/google-oauth-flow";
import { isGoogleConnectedFor } from "../../app/lib/server/google-token";
import { accessEnv, installAccess } from "../support/access-jwt";
import { migrateDb } from "../support/d1";

const T2 = "00000000-0000-4000-8000-0000000000b2";
const FIXED = "https://gallery.381studios.ar";
const multi = {
  ...env,
  ...accessEnv,
  DRIVE_MODE: "google",
  GOOGLE_CLIENT_ID: "c",
  GOOGLE_CLIENT_SECRET: "s",
  TENANT_BASE_DOMAIN: "shots.ar",
  PUBLIC_ORIGIN: FIXED,
} as Env;
let access: Awaited<ReturnType<typeof installAccess>>;
beforeAll(async () => {
  await migrateDb();
  await env.DB.prepare(
    "INSERT OR IGNORE INTO tenants (id, subdomain, name, timezone, locale) VALUES (?1,'dos','Dos','UTC','es')",
  )
    .bind(T2)
    .run();
  await env.DB.prepare("DELETE FROM tenant_admins WHERE tenant_id=?1")
    .bind(T2)
    .run();
  for (const m of ["mallory@b.test", "bob@b.test"])
    await env.DB.prepare(
      "INSERT INTO tenant_admins (email, tenant_id) VALUES (?1,?2)",
    )
      .bind(m, T2)
      .run();
});
beforeEach(async () => {
  await env.DB.prepare(
    "DELETE FROM settings WHERE key LIKE 'google_%' OR key LIKE 'oauth_state_used:%'",
  ).run();
  access = await installAccess();
});

// Cookie tossing: a sibling subdomain plants the co-admin Mallory JWT next to the victim JWT; adminActors unions every verified cookie identity.
describe("login CSRF via a second CF_Authorization cookie", () => {
  it("a state started by Mallory is not finished by a request that is Bob's, even if Mallory's JWT rides along", async () => {
    const r = await handleConnect(
      await access.as(
        "https://dos.shots.ar/admin/google/connect",
        "mallory@b.test",
      ),
      multi,
      T2,
    );
    const state = new URL(r.headers.get("Location")!).searchParams.get(
      "state",
    )!;
    const cookie = `CF_Authorization=${await access.jwtFor("bob@b.test")}; CF_Authorization=${await access.jwtFor("mallory@b.test")}`;
    const f = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            access_token: "A",
            refresh_token: "ATTACKER",
            expires_in: 3600,
            scope: "https://www.googleapis.com/auth/drive.readonly",
          }),
        ),
    );
    const res = await handleCallback(
      new Request(`${FIXED}/admin/google/callback?code=c&state=${state}`, {
        headers: { Cookie: cookie },
      }),
      multi,
      f as never,
    );
    expect(res.status).toBe(400);
    expect(await isGoogleConnectedFor(multi, T2)).toBe(false);
  });
});
