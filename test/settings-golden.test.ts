import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { TENANT_1_ID as T1 } from "../app/lib/constants";
import { runScheduledWarm } from "../app/lib/server/warm";
import { dismissWizard } from "../app/lib/server/admin-wizard/dismiss";
import {
  disconnectGoogleFor,
  isGoogleConnectedFor,
} from "../app/lib/server/google-token";
import { getLogoVersions } from "../app/lib/server/logo";
import {
  deleteTenantSetting,
  getTenantSetting,
  getTenantSettings,
  putTenantSetting,
} from "../app/lib/server/settings";
import { adminLayoutData } from "../app/routes/admin";
import type { DriveClient } from "../app/lib/server/drive-types";
import { migrateDb, resetTables } from "./support/d1";
import { recordingEnv } from "./support/recording-db";

/**
 * T7.2h characterization (recorded on the code BEFORE the conversion, tenant
 * #1 alone): the statements and results of the settings helpers, the Google
 * connection state, the wizard flag, the logo versions, the admin layout and
 * the warm cron's settings reads. The conversion may only add the `tenant_id`
 * predicate / binding.
 */
const shape = (v: unknown): unknown => {
  if (v === T1) return "<tenant1>";
  if (typeof v !== "string") return v;
  return v
    .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "<time>")
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f-]{22}/g, "<uuid>");
};

beforeAll(migrateDb);
beforeEach(() => resetTables("settings", "galleries", "photos"));

describe("T7.2h settings of tenant #1 (golden)", () => {
  it("settings, Google state, wizard, logo, layout and warm cron statements", async () => {
    const base = {
      ...env,
      DRIVE_MODE: "mock",
      ALLOW_DEV_ADMIN: "1",
    } as Env;
    const { e, seen } = recordingEnv(base);
    const out: unknown[] = [];
    await putTenantSetting(e, T1, "refresh_probe", "v1");
    await putTenantSetting(e, T1, "google_refresh_token", "enc");
    await putTenantSetting(e, T1, "sync_last_ok", "2026-01-01T00:00:00Z");
    await putTenantSetting(
      e,
      T1,
      "logo_on_light",
      JSON.stringify({ t: "image/png", v: "abc" }),
    );
    out.push(await getTenantSetting(e, T1, "refresh_probe"));
    out.push([...(await getTenantSettings(e, T1, ["sync_last_ok", "x"]))]);
    out.push(await isGoogleConnectedFor(e, T1));
    out.push(await getLogoVersions(e, T1));
    out.push(
      await adminLayoutData(new Request("http://localhost/admin"), e, T1),
    );
    await disconnectGoogleFor(e, T1);
    out.push(await isGoogleConnectedFor(e, T1));
    await deleteTenantSetting(e, T1, "refresh_probe");
    out.push(await getTenantSetting(e, T1, "refresh_probe"));
    out.push(
      await dismissWizard(e, T1, "/admin").catch((r: Response) => [
        r.status,
        r.headers.get("location"),
      ]),
    );
    out.push(await getTenantSetting(e, T1, "wizard_dismissed"));
    const warm = recordingEnv({ ...env, DRIVE_MODE: "google" } as Env);
    out.push(
      await runScheduledWarm(warm.e, T1, {
        subrequests: () => 0,
      } as unknown as DriveClient),
    );
    const doc = {
      results: out,
      sql: [...seen, ...warm.seen].map((s) => ({
        sql: s.sql,
        binds: s.binds.map(shape),
      })),
    };
    await expect(JSON.stringify(doc, null, 2)).toMatchFileSnapshot(
      "./golden/settings-tenant1.txt",
    );
  });
});
