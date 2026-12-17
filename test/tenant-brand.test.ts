import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getDb, schema } from "../app/db";
import { TENANT_1_ID } from "../app/lib/constants";
import { DEFAULT_STUDIO_NAME } from "../app/lib/default-studio-name";
import { getStudioName } from "../app/lib/server/admin";
import {
  handleGenericManifest,
  handleManifest,
} from "../app/lib/server/manifest";
import {
  canonicalOrigin,
  publicGalleryUrl,
  publicOrigin,
} from "../app/lib/server/public-url";
import { rootData } from "../app/lib/server/root-data";
import { putTenantSetting, SETTINGS_KEYS } from "../app/lib/server/settings";
import { getTenantBrand } from "../app/lib/server/tenant-brand";
import { DEFAULT_TIMEZONE, parseTimezone } from "../app/lib/studio-time";
import { cardData } from "../app/routes/admin.g.$id.card";
import { migrateDb, resetTables } from "./support/d1";
import { recordingEnv } from "./support/recording-db";

/** T7.7: the brand (name, timezone, origin) of each tenant comes from the tenant. */
const T2 = "00000000-0000-4000-8000-000000000002";
const e = {
  ...env,
  DRIVE_MODE: "mock",
  ALLOW_DEV_ADMIN: "1",
  TENANT_BASE_DOMAIN: "shots.ar",
} as Env;
const A = {
  id: TENANT_1_ID,
  subdomain: "studio",
  name: "381 Studios",
  timezone: "America/Argentina/Buenos_Aires",
  customHost: "gallery.381studios.ar",
};
const B = {
  id: T2,
  subdomain: "dos",
  name: "Dos Fotos",
  timezone: "America/Montevideo",
  customHost: null,
};
const GID = "00000000-0000-4000-8000-0000000000b1";
const req = (host = "dos.shots.ar", path = "/") =>
  new Request(`https://${host}${path}`);

beforeAll(migrateDb);
beforeEach(async () => {
  await resetTables("galleries", "settings");
  await env.DB.prepare(
    "INSERT OR IGNORE INTO tenants (id, subdomain, name, timezone, locale) VALUES (?1, 'dos', 'Dos Fotos', 'America/Montevideo', 'es')",
  )
    .bind(T2)
    .run();
  await getDb(env).insert(schema.galleries).values({
    tenantId: T2,
    id: GID,
    driveFolderId: "fB",
    slug: "boda-b",
    title: "Boda B",
    status: "published",
    eventDate: "2026-11-01",
  });
});

describe("T7.7 parseTimezone", () => {
  it.each([
    ["America/Argentina/Buenos_Aires", "America/Argentina/Buenos_Aires"],
    ["  Europe/Madrid ", "Europe/Madrid"],
    ["UTC", "UTC"],
    ["america/montevideo", "America/Montevideo"],
  ])("accepts %j", (i, o) => expect(parseTimezone(i)).toBe(o));
  it.each([
    "",
    "   ",
    "Nope/Zone",
    "+03:00",
    "<script>",
    "a".repeat(65),
    "UTC\0",
    "Europe/\nMadrid",
    42,
    null,
    undefined,
    "../etc",
    "Asia/Tokyo; DROP",
  ])("rejects %j", (i) => expect(parseTimezone(i)).toBeNull());
});

describe("T7.7 studio name and timezone", () => {
  it("tenant B without settings shows tenants.name, never the env name", async () => {
    expect(await getStudioName(e, B)).toBe("Dos Fotos");
    expect((await getTenantBrand(e, B)).timezone).toBe("America/Montevideo");
  });
  it("tenant B with neither setting nor a usable tenants.name shows the neutral default", async () => {
    expect(await getStudioName(e, { id: T2 })).toBe(DEFAULT_STUDIO_NAME);
    expect(await getStudioName(e, { id: T2, name: "bad\u0000name" })).toBe(
      DEFAULT_STUDIO_NAME,
    );
    expect((await getTenantBrand(e, { id: T2 })).timezone).toBe(
      DEFAULT_TIMEZONE,
    );
    expect(
      (await getTenantBrand(e, { id: T2, timezone: "Nope/Zone" })).timezone,
    ).toBe(DEFAULT_TIMEZONE);
  });
  it("the settings win over tenants.name and the env", async () => {
    await putTenantSetting(
      e,
      T2,
      SETTINGS_KEYS.studioName,
      "Estudio <b>Dos</b>",
    );
    await putTenantSetting(
      e,
      T2,
      SETTINGS_KEYS.studioTimezone,
      "Europe/Madrid",
    );
    const b = await getTenantBrand(e, B);
    expect(b).toEqual({
      name: "Estudio <b>Dos</b>",
      timezone: "Europe/Madrid",
    });
  });
  it("a corrupt stored timezone falls back to the tenant's", async () => {
    await putTenantSetting(e, T2, SETTINGS_KEYS.studioTimezone, "Nope/Zone");
    expect((await getTenantBrand(e, B)).timezone).toBe("America/Montevideo");
  });
  it("tenant #1 keeps the env name and timezone; tenant B's settings never reach it", async () => {
    await putTenantSetting(e, T2, SETTINGS_KEYS.studioName, "Otro");
    expect(await getStudioName(e, A)).toBe("381 Studios");
    expect(await getStudioName(e, TENANT_1_ID)).toBe("381 Studios");
    expect(
      (await getTenantBrand({ ...e, TIMEZONE: "Europe/Paris" }, A)).timezone,
    ).toBe("Europe/Paris");
    expect((await getTenantBrand(e, B)).timezone).toBe("America/Montevideo");
  });
  it("tenant #1 settings override the env", async () => {
    await putTenantSetting(e, TENANT_1_ID, SETTINGS_KEYS.studioName, "Nuevo");
    await putTenantSetting(e, TENANT_1_ID, SETTINGS_KEYS.studioTimezone, "UTC");
    expect(await getTenantBrand(e, A)).toEqual({
      name: "Nuevo",
      timezone: "UTC",
    });
  });
  it("one D1 query per request for both, cached per (request, tenant)", async () => {
    const { e: rec, seen } = recordingEnv(e);
    const r = req();
    await getStudioName(rec, B, r);
    await getTenantBrand(rec, B, r);
    await getStudioName(rec, B, r);
    expect(seen).toHaveLength(1);
    expect(seen[0].binds.length).toBeLessThanOrEqual(4);
    await getStudioName(rec, A, r);
    expect(seen).toHaveLength(2);
  });
});

describe("T7.7 public origin of a tenant", () => {
  it("tenant B: its subdomain under the base domain, whatever the request Host says", () => {
    for (const host of ["dos.shots.ar", "evil.test", "gallery.381studios.ar"])
      expect(publicOrigin(e, B, req(host))).toBe("https://dos.shots.ar");
    expect(canonicalOrigin(e, B)).toBe("https://dos.shots.ar");
  });
  it("tenant B with a custom host uses it", () => {
    expect(
      publicOrigin(e, { ...B, customHost: "fotos.dos.example" }, req()),
    ).toBe("https://fotos.dos.example");
  });
  it("tenant B never gets tenant #1's PUBLIC_ORIGIN", () => {
    const o = publicOrigin(
      { ...e, PUBLIC_ORIGIN: "https://gallery.381studios.ar" },
      B,
      req(),
    );
    expect(o).not.toContain("381studios");
  });
  it("tenant #1 keeps PUBLIC_ORIGIN, then its custom host, then the request origin", () => {
    expect(
      publicOrigin(
        { ...e, PUBLIC_ORIGIN: "https://gallery.381studios.ar" },
        A,
        req("x.test"),
      ),
    ).toBe("https://gallery.381studios.ar");
    expect(publicOrigin({ ...e, PUBLIC_ORIGIN: "" }, A, req("x.test"))).toBe(
      "https://gallery.381studios.ar",
    );
    expect(
      publicOrigin(
        { ...e, PUBLIC_ORIGIN: "" },
        { id: TENANT_1_ID },
        req("x.test"),
      ),
    ).toBe("https://x.test");
  });
  it("legacy mode (no base domain) and no custom host: the request origin", () => {
    const legacy = { PUBLIC_ORIGIN: undefined } as Pick<Env, "PUBLIC_ORIGIN">;
    expect(publicOrigin(legacy, B, req("dos.local"))).toBe("https://dos.local");
  });
  it("a subdomain that is not a plain label is never trusted", () => {
    expect(
      publicOrigin(
        e,
        { ...B, subdomain: "a.evil.test/x" },
        req("dos.shots.ar"),
      ),
    ).toBe("https://dos.shots.ar");
  });
  it("gallery links", () => {
    expect(publicGalleryUrl(e, B, req(), "boda-b", "ana")).toBe(
      "https://dos.shots.ar/ana/boda-b",
    );
  });
});

describe("T7.7 what tenant B's pages carry", () => {
  it("root data: name, timezone and origin are B's", async () => {
    const res = await rootData(
      req("dos.shots.ar", "/boda-b"),
      e,
      B as never,
      "n",
    );
    const d = (
      res as unknown as {
        data: { studioName: string; timezone: string; origin?: string };
      }
    ).data;
    expect(d.studioName).toBe("Dos Fotos");
    expect(d.timezone).toBe("America/Montevideo");
    expect(d.origin).toBe("https://dos.shots.ar");
    expect(JSON.stringify(d)).not.toMatch(/381/);
  });
  it("manifests carry B's escaped name", async () => {
    await putTenantSetting(
      e,
      T2,
      SETTINGS_KEYS.studioName,
      `Dos "</script><b>`,
    );
    const generic = (await (
      await handleGenericManifest(req(), e, B)
    ).json()) as { name: string; short_name: string };
    expect(generic.name).toBe(`Dos "</script><b>`);
    const one = (await (
      await handleManifest(
        req("dos.shots.ar", "/api/g/boda-b/manifest.webmanifest"),
        "boda-b",
        e,
        B,
      )
    ).json()) as { name: string };
    expect(one.name).toBe("Boda B");
    const raw = await (await handleGenericManifest(req(), e, B)).text();
    expect(raw).not.toContain("381");
  });
  it("the print card link and name are B's", async () => {
    const d = await cardData(
      new Request("http://localhost:5173/admin/g/x/card"),
      e,
      GID,
      B,
    );
    expect(d.url).toBe("https://dos.shots.ar/boda-b");
    expect(d.studioName).toBe("Dos Fotos");
  });
});
