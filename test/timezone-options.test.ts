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
import {
  getTenantSetting,
  putTenantSetting,
  SETTINGS_KEYS,
} from "../app/lib/server/settings";
import {
  timezoneGroups,
  type ZoneGroup,
} from "../app/lib/server/timezone-options";
import { parseTimezone, utcIsoToLocal } from "../app/lib/studio-time";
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
  afterEach(() => {
    vi.restoreAllMocks();
  });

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
        "America/Argentina/Mendoza",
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
      expect.arrayContaining(["Asia/Tokyo", "Pacific/Auckland", "UTC"]),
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
  it("is a short curated list, each value once and kept as is by the server", () => {
    const zones = all(timezoneGroups(BA, "es", JAN));
    const values = zones.map(([v]) => v);
    expect(values.length).toBeGreaterThanOrEqual(60);
    expect(values.length).toBeLessThanOrEqual(90);
    expect(new Set(values).size).toBe(values.length);
    expect(values.filter((v) => parseTimezone(v) !== v)).toEqual([]);
    expect(zones.filter(([v, l]) => v !== "UTC" && !l.includes(" — "))).toEqual(
      [],
    );
  });
  it("has every country of the Americas", () => {
    const labels = all(timezoneGroups(BA, "en", JAN)).map(([, l]) => l);
    const countries = [
      "Argentina, Uruguay, Chile, Paraguay, Bolivia, Brazil, Peru, Ecuador",
      "Colombia, Venezuela, Guyana, Suriname, Panama, Costa Rica, Nicaragua",
      "Honduras, El Salvador, Guatemala, Belize, Mexico, United States",
      "Canada, Cuba, Dominican Republic, Puerto Rico",
    ]
      .join(", ")
      .split(", ");
    expect(
      countries.filter((c) => !labels.some((l) => l.endsWith(` — ${c}`))),
    ).toEqual([]);
  });
  it("covers every whole and half offset in common use", () => {
    const offsets = new Set(
      [JAN, JUL].flatMap((d) =>
        all(timezoneGroups(BA, "en", d)).map(([, l]) => l.slice(4, 10)),
      ),
    );
    const wanted = [
      ..."−11 −10 −09 −08 −07 −06 −05 −04 −03 −02 −01 +00 +01 +02 +03 +04"
        .split(" ")
        .concat("+05 +06 +07 +08 +09 +10 +11 +12 +13 +14".split(" "))
        .map((h) => `${h}:00`),
      ..."−09:30 −03:30 +03:30 +04:30 +05:30 +05:45 +06:30 +09:30 +10:30".split(
        " ",
      ),
    ];
    expect(wanted.filter((o) => !offsets.has(o))).toEqual([]);
  });
  it.each([
    "2027-01-15T12:00:00Z",
    "2027-07-15T12:00:00Z",
    "2026-12-31T23:30:00Z",
    "2027-03-01T00:15:00Z",
  ])("offsets match the studio clock at %s", (iso) => {
    const wrong = all(timezoneGroups(BA, "en", new Date(iso))).filter(
      ([id, l]) => {
        const m = /UTC([+−])(\d\d):(\d\d)/.exec(l)!;
        const min = (m[1] === "−" ? -1 : 1) * (+m[2] * 60 + +m[3]);
        const wall = utcIsoToLocal(iso, id)!;
        return (
          Date.parse(`${wall.date}T${wall.time}:00Z`) - Date.parse(iso) !==
          min * 60_000
        );
      },
    );
    expect(wrong).toEqual([]);
  });
  it("does not ask the runtime for its zone list or country names", () => {
    const list = vi.spyOn(Intl, "supportedValuesOf");
    const names = vi.spyOn(Intl, "DisplayNames");
    timezoneGroups(BA, "es", new Date("2031-05-05T05:00:00Z"));
    expect(list).not.toHaveBeenCalled();
    expect(names).not.toHaveBeenCalled();
  });
  it.each([
    "America/Buenos_Aires",
    "Asia/Calcutta",
    "Etc/GMT+3",
    "US/Eastern",
    "America/Indiana/Knox",
  ])(
    "a stored zone outside the list (%s) is its own option, unchanged",
    (stored) => {
      const g = timezoneGroups(stored, "es", JAN);
      expect(g[0].key).toBe("current");
      expect(g[0].zones).toHaveLength(1);
      expect(g[0].zones[0][0]).toBe(stored);
      expect(g[0].zones[0][1]).toMatch(/^\(UTC[+−]\d\d:\d\d\) /);
      expect(g[0].zones[0][1]).toContain(stored);
      expect(all(g).map(([v]) => v)).toContain(BA);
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
