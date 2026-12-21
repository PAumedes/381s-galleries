import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { TENANT_1_ID } from "../../app/lib/constants";
import { tenantsAction } from "../../app/lib/server/admin-tenants";
import { clearTenantCache } from "../../app/lib/server/tenant-resolve";
import { accessEnv, installAccess } from "../support/access-jwt";
import { migrateDb } from "../support/d1";

// PUBLIC_ORIGIN (https://pato.shots.ar) is tenant #1's fixed canonical host.
// If tenant #1's subdomain is not `pato` (not renamed yet, or renamed later),
// another tenant can claim `pato` and every link/QR of tenant #1 lands on it.
const multi = {
  ...env,
  ...accessEnv,
  DRIVE_MODE: "google",
  TENANT_BASE_DOMAIN: "shots.ar",
  PUBLIC_ORIGIN: "https://pato.shots.ar",
} as Env;
const HOME = "https://gallery.381studios.ar/admin/tenants";
let access: Awaited<ReturnType<typeof installAccess>>;
beforeAll(migrateDb);
beforeEach(async () => {
  clearTenantCache();
  access = await installAccess();
  await env.DB.prepare("DELETE FROM tenants WHERE id <> ?1")
    .bind(TENANT_1_ID)
    .run();
  await env.DB.prepare("UPDATE tenants SET subdomain='studio' WHERE id=?1")
    .bind(TENANT_1_ID)
    .run();
});

describe("ORIGIN: the PUBLIC_ORIGIN host is protected against another tenant", () => {
  it("a new tenant cannot take subdomain `pato` while tenant #1 is not on it", async () => {
    const r = await tenantsAction(
      await access.as(HOME, "admin@example.com", {
        method: "POST",
        body: new URLSearchParams({
          intent: "create",
          name: "B",
          subdomain: "pato",
        }),
      }),
      multi,
      TENANT_1_ID,
    );
    const row = await env.DB.prepare(
      "SELECT id FROM tenants WHERE subdomain='pato'",
    ).first();
    expect(row).toBeNull();
    expect(r.ok).toBe(false);
  });
});
