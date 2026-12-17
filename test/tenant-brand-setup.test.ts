import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { TENANT_1_ID } from "../app/lib/constants";
import { es } from "../app/i18n/es";
import {
  getTenantSetting,
  putTenantSetting,
  SETTINGS_KEYS,
} from "../app/lib/server/settings";
import { setupAction, setupData } from "../app/routes/admin.setup";
import { migrateDb, resetTables } from "./support/d1";

/** T7.7: the tenant admin edits the studio name and timezone in the setup page. */
const T2 = "00000000-0000-4000-8000-000000000002";
const e = { ...env, DRIVE_MODE: "mock", ALLOW_DEV_ADMIN: "1" } as Env;
const B = {
  id: T2,
  subdomain: "dos",
  name: "Dos Fotos",
  timezone: "America/Montevideo",
};
const post = (f: Record<string, string>, lang = "es") =>
  new Request("http://localhost:5173/admin/setup", {
    method: "POST",
    headers: { Cookie: `admin_lang=${lang}` },
    body: new URLSearchParams({ intent: "studio", ...f }),
  });
const get = () => new Request("http://localhost:5173/admin/setup");

beforeAll(migrateDb);
beforeEach(async () => {
  await resetTables("settings");
  await env.DB.prepare(
    "INSERT OR IGNORE INTO tenants (id, subdomain, name, timezone, locale) VALUES (?1, 'dos', 'Dos Fotos', 'America/Montevideo', 'es')",
  )
    .bind(T2)
    .run();
});

describe("T7.7 setup: studio name and timezone", () => {
  it("shows the tenant's own values, never tenant #1's", async () => {
    const d = await setupData(get(), e, B);
    expect(d.studioName).toBe("Dos Fotos");
    expect(d.timezone).toBe("America/Montevideo");
    const one = await setupData(get(), e, TENANT_1_ID);
    expect(one.studioName).toBe("381 Studios");
    expect(one.timezone).toBe("America/Argentina/Buenos_Aires");
  });
  it("saves both, canonical, for the tenant only", async () => {
    const r = await setupAction(
      post({ studioName: "  Mi Estudio ", timezone: "europe/madrid" }),
      e,
      B,
    );
    expect(r.ok).toBe(true);
    expect(await getTenantSetting(e, T2, SETTINGS_KEYS.studioName)).toBe(
      "Mi Estudio",
    );
    expect(await getTenantSetting(e, T2, SETTINGS_KEYS.studioTimezone)).toBe(
      "Europe/Madrid",
    );
    expect(
      await getTenantSetting(e, TENANT_1_ID, SETTINGS_KEYS.studioName),
    ).toBeUndefined();
    expect((await setupData(get(), e, B)).timezone).toBe("Europe/Madrid");
  });
  it("a save without a timezone field leaves the timezone alone", async () => {
    await putTenantSetting(e, T2, SETTINGS_KEYS.studioTimezone, "UTC");
    expect((await setupAction(post({ studioName: "Otro" }), e, B)).ok).toBe(
      true,
    );
    expect(await getTenantSetting(e, T2, SETTINGS_KEYS.studioTimezone)).toBe(
      "UTC",
    );
  });
  it("an empty timezone goes back to the default of the tenant", async () => {
    await putTenantSetting(e, T2, SETTINGS_KEYS.studioTimezone, "UTC");
    expect(
      (await setupAction(post({ studioName: "Otro", timezone: "" }), e, B)).ok,
    ).toBe(true);
    expect(
      await getTenantSetting(e, T2, SETTINGS_KEYS.studioTimezone),
    ).toBeUndefined();
    expect((await setupData(get(), e, B)).timezone).toBe("America/Montevideo");
  });
  it.each([
    "Nope/Zone",
    "+03:00",
    "<script>alert(1)</script>",
    "UTC\0",
    "a".repeat(80),
  ])(
    "rejects the timezone %j and saves nothing, in Spanish and English",
    async (tz) => {
      const r = await setupAction(
        post({ studioName: "Nuevo", timezone: tz }),
        e,
        B,
      );
      expect(r.ok).toBe(false);
      expect(r.error).toBe(es["admin.msg.timezoneInvalid"]);
      expect(
        await getTenantSetting(e, T2, SETTINGS_KEYS.studioName),
      ).toBeUndefined();
      expect(
        await getTenantSetting(e, T2, SETTINGS_KEYS.studioTimezone),
      ).toBeUndefined();
      const en = await setupAction(
        post({ studioName: "Nuevo", timezone: tz }, "en"),
        e,
        B,
      );
      expect(en.error).not.toBe(r.error);
    },
  );
  it("a long or control-character name is still refused", async () => {
    for (const n of ["", "x".repeat(61), "a\u0000b", "a\nb"]) {
      const r = await setupAction(
        post({ studioName: n, timezone: "UTC" }),
        e,
        B,
      );
      expect(r.ok).toBe(false);
    }
    expect(
      await getTenantSetting(e, T2, SETTINGS_KEYS.studioTimezone),
    ).toBeUndefined();
  });
  it("markup in the name is stored as text (every renderer escapes it)", async () => {
    const name = `<img src=x onerror=alert(1)> "q" 'a' & </script>`;
    expect((await setupAction(post({ studioName: name }), e, B)).ok).toBe(true);
    expect((await setupData(get(), e, B)).studioName).toBe(name);
  });
});
