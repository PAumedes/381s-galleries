import { env } from "cloudflare:workers";
import { beforeAll, expect, it, vi } from "vitest";
import { getDb, schema } from "../../app/db";
import { TENANT_1_ID } from "../../app/lib/constants";
import {
  saveClientLogo,
  serveClientLogo,
} from "../../app/lib/server/client-logo";
import { migrateDb, resetTables } from "../support/d1";
import { PNG } from "../logo-fixtures";

// Adversarial: a locked request with forged cookies must cost HMAC work linear
// in the number of cookies, not (cookies of the client) x (album cookies).
const e = { ...env, DRIVE_MODE: "mock" } as Env;
const CA = "cccccccc-0000-0000-0000-00000000000a";
const ALBUMS = 30;
const CLIENT_COOKIES = 100;

beforeAll(async () => {
  await migrateDb();
  await resetTables("galleries", "clients");
  const db = getDb(env);
  await db.insert(schema.clients).values({
    tenantId: TENANT_1_ID,
    id: CA,
    slug: "acme",
    name: "ACME",
    pinHash: "client-hash",
  });
  for (let i = 0; i < ALBUMS; i++)
    await db.insert(schema.galleries).values({
      tenantId: TENANT_1_ID,
      id: `g-${i}`,
      driveFolderId: `drive-${i}`,
      slug: `album-${i}`,
      title: "T",
      status: "published",
      clientId: CA,
      pinHash: "own-hash",
    });
  await saveClientLogo(e, TENANT_1_ID, CA, PNG);
});

it("forged cookies do not multiply signature checks", async () => {
  const row = await env.DB.prepare("SELECT logo_v FROM clients WHERE id = ?1")
    .bind(CA)
    .first<{ logo_v: string }>();
  const cookie = [
    ...Array<string>(CLIENT_COOKIES).fill(
      `c_${CA.replaceAll("-", "")}=e30.AAAA`,
    ),
    ...Array.from({ length: ALBUMS }, (_, i) => `g_g${i}=e30.AAAA`),
  ].join("; ");
  const verify = vi.spyOn(crypto.subtle, "verify");
  const res = await serveClientLogo(
    new Request(
      `https://gallery.381studios.ar/brand/client-logo/acme?v=${row!.logo_v}`,
      { headers: { Cookie: cookie } },
    ),
    e,
    TENANT_1_ID,
    "acme",
  );
  expect(res.status).toBe(404);
  // Each cookie needs one check at most.
  expect(verify.mock.calls.length).toBeLessThanOrEqual(CLIENT_COOKIES + ALBUMS);
  verify.mockRestore();
});
