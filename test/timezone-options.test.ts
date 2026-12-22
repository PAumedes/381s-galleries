import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  getTenantSetting,
  putTenantSetting,
  SETTINGS_KEYS,
} from "../app/lib/server/settings";
import { COUNTRY_ZONES, MODERN_ID } from "../app/lib/server/timezone-countries";
import {
  timezoneGroups,
  type ZoneGroup,
} from "../app/lib/server/timezone-options";
import { parseTimezone } from "../app/lib/studio-time";
import { setupAction, setupData } from "../app/routes/admin.setup";
import { migrateDb, resetTables } from "./support/d1";

const BA = "America/Argentina/Buenos_Aires";
const JAN = new Date("2027-01-15T12:00:00Z");
const JUL = new Date("2027-07-15T12:00:00Z");
const all = (g: ZoneGroup[]) => g.flatMap((x) => x.zones);
const label = (g: ZoneGroup[], id: string) =>
  all(g).find(([v]) => v === id)?.[1];
const group = (g: ZoneGroup[], key: ZoneGroup["key"]) =>
  g.find((x) => x.key === key)?.zones.map(([v]) => v) ?? [];

describe("T7.7 time zone dropdown options", () => {
  it("labels offset, city and country in Spanish and English", () => {
    const es = timezoneGroups(BA, "es", JAN);
    const en = timezoneGroups(BA, "en", JAN);
    expect(label(es, BA)).toBe("(UTC−03:00) Buenos Aires — Argentina");
    expect(label(en, BA)).toBe("(UTC−03:00) Buenos Aires — Argentina");
    expect(label(es, "America/New_York")).toBe(
      "(UTC−05:00) Nueva York — Estados Unidos",
    );
    expect(label(en, "America/New_York")).toBe(
      "(UTC−05:00) New York — United States",
    );
    expect(label(es, "Europe/London")).toBe(
      "(UTC+00:00) Londres — Reino Unido",
    );
    expect(label(es, "UTC")).toBe("(UTC+00:00) UTC");
  });
  it("computes offsets for the given date (DST, half hours)", () => {
    const jan = timezoneGroups(BA, "en", JAN);
    const jul = timezoneGroups(BA, "en", JUL);
    expect(label(jan, "Europe/London")).toMatch(/^\(UTC\+00:00\)/);
    expect(label(jul, "Europe/London")).toMatch(/^\(UTC\+01:00\)/);
    expect(label(jan, "Asia/Kolkata")).toBe("(UTC+05:30) Kolkata — India");
  });
  it("orders Argentina and neighbours, Americas, Europe, others", () => {
    const g = timezoneGroups(BA, "es", JAN);
    expect(g.map((x) => x.key)).toEqual([
      "home",
      "americas",
      "europe",
      "other",
    ]);
    const home = group(g, "home");
    expect(home[0]).toBe(BA);
    expect(home).toEqual(
      expect.arrayContaining([
        "America/Argentina/Ushuaia",
        "America/Montevideo",
        "America/Santiago",
        "America/Asuncion",
        "America/La_Paz",
        "America/Sao_Paulo",
      ]),
    );
    expect(group(g, "americas")).toContain("America/New_York");
    expect(group(g, "europe")).toContain("Europe/Madrid");
    expect(group(g, "other")).toEqual(
      expect.arrayContaining(["Asia/Tokyo", "Pacific/Easter", "UTC"]),
    );
  });
  it("sorts the non-home groups by offset", () => {
    const groups = timezoneGroups(BA, "en", JAN);
    expect(groups).toHaveLength(4);
    for (const x of groups.slice(1)) {
      const minutes = x.zones.map(([, l]) => {
        const m = /UTC([+−])(\d\d):(\d\d)/.exec(l)!;
        return (m[1] === "−" ? -1 : 1) * (+m[2] * 60 + +m[3]);
      });
      expect(minutes).toEqual([...minutes].sort((a, b) => a - b));
    }
  });
  it("offers every zone of the runtime once, with a country, as a value the server keeps as is", () => {
    const zones = all(timezoneGroups(BA, "es", JAN));
    const values = zones.map(([v]) => v);
    expect(values).toHaveLength(Intl.supportedValuesOf("timeZone").length + 1);
    expect(new Set(values).size).toBe(values.length);
    expect(values.filter((v) => parseTimezone(v) !== v)).toEqual([]);
    expect(zones.filter(([v, l]) => v !== "UTC" && !l.includes(" — "))).toEqual(
      [],
    );
    for (const legacy of [
      "America/Buenos_Aires",
      "Asia/Calcutta",
      "Europe/Kiev",
    ])
      expect(values).not.toContain(legacy);
  });
  it.each([
    ["America/Buenos_Aires", BA],
    ["Asia/Calcutta", "Asia/Kolkata"],
  ])(
    "a stored legacy spelling %s replaces %s without a duplicate",
    (stored, modern) => {
      const g = timezoneGroups(stored, "en", JAN);
      const values = all(g).map(([v]) => v);
      expect(values).toContain(stored);
      expect(values).not.toContain(modern);
      expect(g.map((x) => x.key)).not.toContain("current");
    },
  );
  it.each(["Etc/GMT+3", "US/Eastern", "Etc/UTC"])(
    "a stored zone outside the list (%s) comes first, unchanged",
    (stored) => {
      const g = timezoneGroups(stored, "es", JAN);
      expect(g[0].key).toBe("current");
      expect(g[0].zones).toHaveLength(1);
      expect(g[0].zones[0][0]).toBe(stored);
      expect(g[0].zones[0][1]).toMatch(/^\(UTC[+−]\d\d:\d\d\) /);
      expect(g[0].zones[0][1]).toContain(stored);
    },
  );
});

describe("T7.7 setup: time zone options in the loader", () => {
  const e = { ...env, DRIVE_MODE: "mock", ALLOW_DEV_ADMIN: "1" } as Env;
  const T2 = "00000000-0000-4000-8000-000000000002";
  const B = {
    id: T2,
    subdomain: "dos",
    name: "Dos",
    timezone: "America/Montevideo",
  };
  const URL_ = "http://localhost:5173/admin/setup";

  beforeAll(migrateDb);
  beforeEach(async () => {
    await resetTables("settings");
    await env.DB.prepare(
      "INSERT OR IGNORE INTO tenants (id, subdomain, name, timezone, locale) VALUES (?1, 'dos', 'Dos', 'America/Montevideo', 'es')",
    )
      .bind(T2)
      .run();
  });

  it("labels in the admin language and includes the stored zone", async () => {
    const es = await setupData(new Request(URL_), e, B);
    expect(label(es.timezoneGroups, "Europe/London")).toContain("Londres");
    expect(label(es.timezoneGroups, es.timezone)).toContain("Montevideo");
    const en = await setupData(
      new Request(URL_, { headers: { Cookie: "admin_lang=en" } }),
      e,
      B,
    );
    expect(label(en.timezoneGroups, "Europe/London")).toContain("London");
  });
  it.each(["America/Buenos_Aires", "Etc/GMT+3", "US/Eastern"])(
    "saving the offered value of a stored %s does not change it",
    async (stored) => {
      await putTenantSetting(e, T2, SETTINGS_KEYS.studioTimezone, stored);
      const d = await setupData(new Request(URL_), e, B);
      expect(label(d.timezoneGroups, stored)).toBeDefined();
      const r = await setupAction(
        new Request(URL_, {
          method: "POST",
          body: new URLSearchParams({
            intent: "studio",
            studioName: "Dos",
            timezone: d.timezone,
          }),
        }),
        e,
        B,
      );
      expect(r.ok).toBe(true);
      expect(await getTenantSetting(e, T2, SETTINGS_KEYS.studioTimezone)).toBe(
        stored,
      );
    },
  );
});

describe("T7.7 time zone country table", () => {
  it("agrees with the runtime's own country data", () => {
    const wrong: string[] = [];
    for (const [country, zones] of Object.entries(COUNTRY_ZONES)) {
      const locale = new Intl.Locale(`und-${country}`) as Intl.Locale & {
        getTimeZones(): string[];
      };
      const known = locale.getTimeZones().map((z) => MODERN_ID[z] ?? z);
      wrong.push(...zones.split(" ").filter((z) => !known.includes(z)));
    }
    expect(wrong).toEqual([]);
  });
});
