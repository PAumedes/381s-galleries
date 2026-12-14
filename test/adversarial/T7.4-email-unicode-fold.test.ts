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
import { TENANT_1_ID } from "../../app/lib/constants";
import { requireAdmin } from "../../app/lib/server/auth";
import {
  isTenantAdmin,
  normalizeEmail,
} from "../../app/lib/server/tenant-admin";
import { accessEnv, installAccess } from "../support/access-jwt";
import { migrateDb } from "../support/d1";

const multi = {
  ...env,
  ...accessEnv,
  DRIVE_MODE: "google",
  TENANT_BASE_DOMAIN: "shots.ar",
} as Env;

beforeAll(async () => {
  await migrateDb();
});
beforeEach(async () => {
  await env.DB.prepare("DELETE FROM tenant_admins").run();
});
afterEach(() => vi.unstubAllGlobals());

describe("T7.4 adversarial: JS toLowerCase vs SQLite lower() (ASCII only)", () => {
  it("a KELVIN SIGN address must not be folded into the ASCII admin's address", async () => {
    await env.DB.prepare(
      "INSERT INTO tenant_admins (email, tenant_id) VALUES ('kevin@b.test', ?)",
    )
      .bind(TENANT_1_ID)
      .run();
    expect(normalizeEmail("Kevin@b.test")).not.toBe("kevin@b.test");
    expect(await isTenantAdmin(multi, TENANT_1_ID, "Kevin@b.test")).toBe(false);
  });

  it("a row the DB CHECK accepts (non-ASCII capital) must still let that admin in", async () => {
    // SQLite lower() leaves "É" alone, so the CHECK email = lower(email) passes.
    await env.DB.prepare(
      "INSERT INTO tenant_admins (email, tenant_id) VALUES ('Émile@b.test', ?)",
    )
      .bind(TENANT_1_ID)
      .run();
    expect(await isTenantAdmin(multi, TENANT_1_ID, "Émile@b.test")).toBe(true);
    const access = await installAccess();
    await requireAdmin(
      await access.as("https://studio.shots.ar/admin", "Émile@b.test"),
      multi,
      TENANT_1_ID,
    );
  });
});
