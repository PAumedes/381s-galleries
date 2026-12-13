import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { TENANT_1_ID } from "../app/lib/constants";
import * as googleAuth from "../app/lib/server/google-auth";
import * as googleToken from "../app/lib/server/google-token";
import * as settings from "../app/lib/server/settings";
import {
  deleteTenantSetting,
  getTenantSetting,
  putTenantSetting,
  SETTINGS_KEYS,
} from "../app/lib/server/settings";
import {
  dismissWizard,
  wizardDismissed,
} from "../app/lib/server/admin-wizard/dismiss";
import {
  disconnectGoogleFor,
  isGoogleConnectedFor,
} from "../app/lib/server/google-token";
import { getLogoVersions, resetLogos, saveLogo } from "../app/lib/server/logo";
import { runScheduledWarm } from "../app/lib/server/warm";
import type { DriveClient } from "../app/lib/server/drive-types";
import { adminLayoutData } from "../app/routes/admin";
import { PNG } from "./logo-fixtures";
import { migrateDb, resetTables } from "./support/d1";

/**
 * T7.2h isolation: settings, Google connection state, logo and wizard flag
 * with TWO tenants, both seeded; nothing reads or writes a setting without a
 * tenant any more.
 */
const T1 = TENANT_1_ID;
const T2 = "00000000-0000-4000-8000-000000000002";
const SIDES = [T1, T2] as const;
const base = { ...env, DRIVE_MODE: "mock", ALLOW_DEV_ADMIN: "1" } as Env;
const LOGO_V = ["0123456789abcdef", "fedcba9876543210"] as const;
const noDrive = { subrequests: () => 0 } as unknown as DriveClient;

async function seed() {
  for (const [i, t] of SIDES.entries()) {
    const n = i + 1;
    await putTenantSetting(base, t, SETTINGS_KEYS.googleRefreshToken, `r${n}`);
    await putTenantSetting(base, t, SETTINGS_KEYS.googleAccessToken, `a${n}`);
    await putTenantSetting(
      base,
      t,
      SETTINGS_KEYS.syncLastOk,
      `2026-01-0${n}T00:00:00Z`,
    );
    await putTenantSetting(
      base,
      t,
      SETTINGS_KEYS.syncLastError,
      JSON.stringify({ at: `2026-02-0${n}T00:00:00Z`, message: `err${n}` }),
    );
    await putTenantSetting(base, t, SETTINGS_KEYS.driveRootName, `Root ${n}`);
    await putTenantSetting(base, t, SETTINGS_KEYS.wizardDismissed, "1");
    await putTenantSetting(
      base,
      t,
      SETTINGS_KEYS.logoOnLight,
      JSON.stringify({ t: "image/png", v: LOGO_V[i] }),
    );
  }
}

beforeAll(async () => {
  await migrateDb();
  // T7.2z drops these; the warm_stamp trigger writes one settings row per tenant.
  await env.DB.prepare("DROP INDEX IF EXISTS settings_key_idx").run();
  await env.DB.prepare(
    "INSERT OR IGNORE INTO tenants (id, subdomain, name, timezone, locale) VALUES (?1, 'dos', 'Dos', 'UTC', 'es')",
  )
    .bind(T2)
    .run();
});
beforeEach(async () => {
  await resetTables("settings", "galleries", "photos");
  await seed();
});

describe("T7.2h the tenant-less helpers are gone", () => {
  it("settings.ts and google-token.ts export no tenant-less accessor", () => {
    for (const n of ["getSetting", "putSetting", "deleteSetting"])
      expect(settings).not.toHaveProperty(n);
    for (const m of [googleToken, googleAuth])
      for (const n of ["isGoogleConnected", "disconnectGoogle"])
        expect(m).not.toHaveProperty(n);
  });
});

describe("T7.2h settings per tenant", () => {
  it("put, get and delete touch only the named tenant", async () => {
    await putTenantSetting(base, T2, "probe", "b");
    await putTenantSetting(base, T1, "probe", "a");
    expect(await getTenantSetting(base, T1, "probe")).toBe("a");
    expect(await getTenantSetting(base, T2, "probe")).toBe("b");
    await deleteTenantSetting(base, T1, "probe");
    expect(await getTenantSetting(base, T1, "probe")).toBeUndefined();
    expect(await getTenantSetting(base, T2, "probe")).toBe("b");
    await putTenantSetting(base, T2, "probe", "b2");
    expect(await getTenantSetting(base, T1, "probe")).toBeUndefined();
  });
});

describe("T7.2h Google connection state per tenant", () => {
  it("disconnecting one tenant keeps the other connected", async () => {
    for (const t of SIDES)
      expect(await isGoogleConnectedFor(base, t)).toBe(true);
    await disconnectGoogleFor(base, T2);
    expect(await isGoogleConnectedFor(base, T2)).toBe(false);
    expect(await isGoogleConnectedFor(base, T1)).toBe(true);
    expect(
      await getTenantSetting(base, T1, SETTINGS_KEYS.googleAccessToken),
    ).toBe("a1");
    expect(await getTenantSetting(base, T2, SETTINGS_KEYS.driveRootName)).toBe(
      "Root 2",
    );
  });
});

describe("T7.2h admin layout status per tenant", () => {
  it.each(SIDES.map((t, i) => [t, i + 1] as const))(
    "tenant %s sees only its own connection, last sync and last error",
    async (t, n) => {
      const d = await adminLayoutData(
        new Request("http://localhost/admin"),
        base,
        t,
      );
      expect(d.connected).toBe(true);
      expect(d.lastSyncAt).toBe(`2026-01-0${n}T00:00:00Z`);
      expect(JSON.stringify(d.lastError)).toContain(`err${n}`);
    },
  );

  it("a tenant without its own rows sees nothing of the other", async () => {
    await resetTables("settings");
    await putTenantSetting(base, T1, SETTINGS_KEYS.googleRefreshToken, "r1");
    await putTenantSetting(
      base,
      T1,
      SETTINGS_KEYS.syncLastOk,
      "2026-01-01T00:00:00Z",
    );
    const d = await adminLayoutData(
      new Request("http://localhost/admin"),
      base,
      T2,
    );
    expect(d.connected).toBe(false);
    expect(d.lastSyncAt).toBeNull();
    expect(d.lastError).toBeNull();
  });
});

describe("T7.2h wizard flag per tenant", () => {
  it("dismissing for one tenant leaves the other undismissed", async () => {
    await resetTables("settings");
    expect(await wizardDismissed(base, T1)).toBe(false);
    expect(await wizardDismissed(base, T2)).toBe(false);
    const r = await dismissWizard(base, T2, "/admin").catch(
      (x) => x as Response,
    );
    expect((r as Response).status).toBe(303);
    expect(await wizardDismissed(base, T2)).toBe(true);
    expect(await wizardDismissed(base, T1)).toBe(false);
  });
});

describe("T7.2h logo metadata per tenant", () => {
  it("versions are per tenant and a reset of one keeps the other", async () => {
    expect(await getLogoVersions(base, T1)).toEqual({
      onLight: LOGO_V[0],
      onDark: null,
    });
    expect(await getLogoVersions(base, T2)).toEqual({
      onLight: LOGO_V[1],
      onDark: null,
    });
    await resetLogos(base, T2);
    expect(await getLogoVersions(base, T2)).toEqual({
      onLight: null,
      onDark: null,
    });
    expect(await getLogoVersions(base, T1)).toEqual({
      onLight: LOGO_V[0],
      onDark: null,
    });
  });

  it("saving a logo for B does not touch A", async () => {
    const r = await saveLogo(base, T2, "on-dark", PNG);
    expect(r.ok).toBe(true);
    expect((await getLogoVersions(base, T1)).onDark).toBeNull();
    expect((await getLogoVersions(base, T2)).onDark).toMatch(/^[0-9a-f]{16}$/);
  });
});

describe("T7.2h warm cron reads tenant #1's settings explicitly", () => {
  const wenv = { ...env, DRIVE_MODE: "google" } as Env;
  const future = () => new Date(Date.now() + 300_000).toISOString();

  it("another tenant's held sync lock does not stop tenant #1", async () => {
    await putTenantSetting(base, T2, SETTINGS_KEYS.syncLock, `${future()}|x`);
    const r = await runScheduledWarm(wenv, TENANT_1_ID, noDrive);
    expect(r.skipped).toBeUndefined();
  });

  it("tenant #1's held sync lock stops it even when tenant 2 has none", async () => {
    await putTenantSetting(base, T1, SETTINGS_KEYS.syncLock, `${future()}|x`);
    expect((await runScheduledWarm(wenv, TENANT_1_ID, noDrive)).skipped).toBe(
      "sync_running",
    );
  });

  it("another tenant's warm_idle does not skip tenant #1", async () => {
    await putTenantSetting(base, T2, SETTINGS_KEYS.warmIdle, future());
    expect(
      (await runScheduledWarm(wenv, TENANT_1_ID, noDrive)).skipped,
    ).toBeUndefined();
  });
});
