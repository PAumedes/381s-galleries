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
import { TENANT_1_ID } from "../app/lib/constants";
import {
  tenantsAction,
  tenantsListData,
  type TenantsActionResult,
} from "../app/lib/server/admin-tenants";
import {
  galleryCap,
  galleryCount,
  galleryUsage,
} from "../app/lib/server/gallery-cap";
import { canonicalOrigin } from "../app/lib/server/public-url";
import { observePrepares } from "../app/lib/server/tenant-db";
import {
  clearTenantCache,
  resolveTenant,
} from "../app/lib/server/tenant-resolve";
import { accessEnv, installAccess } from "./support/access-jwt";
import { migrateDb, resetTables } from "./support/d1";
import {
  addTenant,
  countAll,
  listAll,
  putObjects,
  seedTenant,
  TA,
  TB,
} from "./support/tenant-seed";

/** T7.8 owner UI, server side: the tenant manager at /admin/tenants. */
const OWNER = "admin@example.com"; // ADMIN_EMAIL (tenant #1's bootstrap admin)
const ALICE = "alice@owner.test"; // tenant_admins row of tenant #1
const BOB = "bob@b.test"; // admin of tenant TB only
const multi = {
  ...env,
  ...accessEnv,
  DRIVE_MODE: "google",
  TENANT_BASE_DOMAIN: "shots.ar",
} as Env;
const HOME = "https://studio.shots.ar/admin/tenants";
const OTHER = "https://beta.shots.ar/admin/tenants";
const ALL = [
  "photo_approvals",
  "favorites",
  "downloads",
  "gallery_views",
  "visitors",
  "photo_versions",
  "delivery_rounds",
  "photos",
  "galleries",
  "clients",
  "rate_limits",
  "settings",
  "ignored_folders",
  "tenant_admins",
];

let access: Awaited<ReturnType<typeof installAccess>>;
beforeAll(migrateDb);
beforeEach(async () => {
  clearTenantCache();
  access = await installAccess();
  await resetTables(...ALL);
  await env.DB.prepare("DELETE FROM tenants WHERE id <> ?1")
    .bind(TENANT_1_ID)
    .run();
  for (const k of await listAll("")) await env.CACHE.delete(k);
  await addTenant(TA, "alpha");
  await addTenant(TB, "beta");
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO tenant_admins (email, tenant_id) VALUES (?1, ?2)",
    ).bind(ALICE, TENANT_1_ID),
    env.DB.prepare(
      "INSERT INTO tenant_admins (email, tenant_id) VALUES (?1, ?2)",
    ).bind(BOB, TB),
  ]);
});
afterEach(() => vi.unstubAllGlobals());

const form = (o: Record<string, string>) => new URLSearchParams(o);
const post = (
  email: string | null,
  body: Record<string, string>,
  url = HOME,
  h: Record<string, string> = {},
) =>
  email
    ? access.as(url, email, { method: "POST", body: form(body), headers: h })
    : Promise.resolve(
        new Request(url, { method: "POST", body: form(body), headers: h }),
      );
async function act(
  body: Record<string, string>,
  email = OWNER,
  tenant = TENANT_1_ID,
  url = HOME,
) {
  return tenantsAction(await post(email, body, url), multi, tenant);
}
const status = async (p: Promise<unknown>) => {
  try {
    const v = await p;
    return v instanceof Response ? v.status : 200;
  } catch (e) {
    return e instanceof Response ? e.status : -1;
  }
};
const row = (id: string) =>
  env.DB.prepare("SELECT * FROM tenants WHERE id = ?1")
    .bind(id)
    .first<Record<string, unknown>>();
const bySub = (s: string) =>
  env.DB.prepare("SELECT * FROM tenants WHERE subdomain = ?1")
    .bind(s)
    .first<Record<string, unknown>>();
const admins = async (id: string) =>
  (
    await env.DB.prepare(
      "SELECT email FROM tenant_admins WHERE tenant_id = ?1 ORDER BY email",
    )
      .bind(id)
      .all<{ email: string }>()
  ).results.map((r) => r.email);
const list = async (email = OWNER) =>
  tenantsListData(await access.as(HOME, email), multi, TENANT_1_ID);
const snapshot = async () =>
  JSON.stringify([
    (await env.DB.prepare("SELECT * FROM tenants ORDER BY id").all()).results,
    (
      await env.DB.prepare(
        "SELECT * FROM tenant_admins ORDER BY tenant_id, email",
      ).all()
    ).results,
  ]);

describe("T7.8 only the platform owner reaches the tenant manager", () => {
  const MUTATIONS: Record<string, string>[] = [
    { intent: "create", name: "Evil", subdomain: "evil" },
    {
      intent: "save",
      id: TB,
      name: "Hacked",
      subdomain: "beta",
      customHost: "",
      maxGalleries: "9",
    },
    { intent: "adminAdd", id: TB, email: "evil@x.test" },
    { intent: "adminRemove", id: TB, email: BOB },
    { intent: "delete", id: TA, confirm: "alpha" },
  ];

  it("the owner (ADMIN_EMAIL) and an admin row of tenant #1 are let in on tenant #1's host", async () => {
    for (const who of [OWNER, ALICE]) {
      const d = await list(who);
      expect(d.tenants.map((t) => t.subdomain).sort()).toEqual([
        "alpha",
        "beta",
        "studio",
      ]);
    }
  });

  it("an admin of another tenant gets 404 on the loader and on EVERY action posted directly, and nothing changes", async () => {
    const before = await snapshot();
    expect(
      await status(tenantsListData(await access.as(OTHER, BOB), multi, TB)),
    ).toBe(404);
    for (const body of MUTATIONS) {
      expect(
        await status(tenantsAction(await post(BOB, body, OTHER), multi, TB)),
        body.intent,
      ).toBe(404);
    }
    expect(await snapshot()).toBe(before);
  });

  it("the owner's identity on another tenant's host is nobody (401), and so is anyone anonymous", async () => {
    const before = await snapshot();
    expect(
      await status(tenantsListData(await access.as(OTHER, ALICE), multi, TB)),
    ).toBe(401);
    expect(
      await status(tenantsListData(new Request(HOME), multi, TENANT_1_ID)),
    ).toBe(401);
    for (const body of MUTATIONS) {
      expect(
        await status(tenantsAction(await post(null, body), multi, TENANT_1_ID)),
      ).toBe(401);
      expect(
        await status(tenantsAction(await post(BOB, body), multi, TENANT_1_ID)),
      ).toBe(401);
      expect(
        await status(tenantsAction(await post(ALICE, body, OTHER), multi, TB)),
      ).toBe(401);
    }
    expect(await snapshot()).toBe(before);
  });

  it("a cross-site POST from the owner is refused (403) before anything is read or written", async () => {
    const before = await snapshot();
    for (const h of [
      { "Sec-Fetch-Site": "cross-site" },
      { Origin: "https://evil.example" },
    ])
      for (const body of MUTATIONS)
        expect(
          await status(
            tenantsAction(await post(OWNER, body, HOME, h), multi, TENANT_1_ID),
          ),
        ).toBe(403);
    expect(await snapshot()).toBe(before);
  });

  it("legacy single-tenant mode (no TENANT_BASE_DOMAIN) has no tenant manager: 404", async () => {
    const legacy = {
      ...multi,
      TENANT_BASE_DOMAIN: undefined,
    } as unknown as Env;
    expect(
      await status(
        tenantsListData(await access.as(HOME, OWNER), legacy, TENANT_1_ID),
      ),
    ).toBe(404);
    expect(
      await status(
        tenantsAction(await post(OWNER, MUTATIONS[0]), legacy, TENANT_1_ID),
      ),
    ).toBe(404);
    expect(await bySub("evil")).toBeNull();
  });

  it("an unknown intent and a non-form body are plain failures, never a 500", async () => {
    expect((await act({ intent: "nope" })).ok).toBe(false);
    const r = await tenantsAction(
      await access.as(HOME, OWNER, {
        method: "POST",
        body: "{}",
        headers: { "Content-Type": "application/json" },
      }),
      multi,
      TENANT_1_ID,
    );
    expect(r.ok).toBe(false);
  });

  it("a body over the cap is refused without being parsed", async () => {
    const big = form({
      intent: "create",
      name: "x".repeat(40_000),
      subdomain: "big",
    });
    const r = await tenantsAction(
      await access.as(HOME, OWNER, { method: "POST", body: big }),
      multi,
      TENANT_1_ID,
    );
    expect(r.ok).toBe(false);
    expect(await bySub("big")).toBeNull();
  });
});

describe("T7.8 the list", () => {
  it("shows name, subdomain, custom host, galleries / cap, Google connected and admins per tenant", async () => {
    await seedTenant(TA, "a");
    await env.DB.prepare(
      "UPDATE tenants SET max_galleries = 3, custom_host = 'photos.alpha.example' WHERE id = ?1",
    )
      .bind(TA)
      .run();
    const d = await list();
    const a = d.tenants.find((t) => t.id === TA)!;
    expect(a).toMatchObject({
      name: "Studio alpha",
      subdomain: "alpha",
      customHost: "photos.alpha.example",
      galleries: 1,
      maxGalleries: 3,
      connected: true,
      admins: 1,
      owner: false,
    });
    const b = d.tenants.find((t) => t.id === TB)!;
    expect(b).toMatchObject({
      galleries: 0,
      maxGalleries: null,
      connected: false,
      admins: 1,
    });
    expect(d.tenants.find((t) => t.id === TENANT_1_ID)!.owner).toBe(true);
    expect(d.baseDomain).toBe("shots.ar");
  });

  it("the public host of each row is the canonical origin's (custom host wins, else subdomain.base)", async () => {
    await env.DB.prepare(
      "UPDATE tenants SET custom_host = 'photos.alpha.example' WHERE id = ?1",
    )
      .bind(TA)
      .run();
    const d = await list();
    expect(d.tenants.find((t) => t.id === TA)!.host).toBe(
      "photos.alpha.example",
    );
    expect(d.tenants.find((t) => t.id === TB)!.host).toBe("beta.shots.ar");
    expect(canonicalOrigin(multi, { id: TB, subdomain: "beta" })).toBe(
      "https://beta.shots.ar",
    );
  });

  it("carries no Drive id, no token, no R2 key and no photo data", async () => {
    await seedTenant(TA, "a");
    const text = JSON.stringify(await list());
    for (const leak of [
      "folder-a",
      "secret",
      "t/",
      "drive_",
      "hr",
      "a@admin.test",
    ])
      expect(text, leak).not.toContain(leak);
  });

  it("archived galleries count toward the number shown and toward the cap (the owner decided: delete one to make room)", async () => {
    await env.DB.prepare("UPDATE tenants SET max_galleries = 2 WHERE id = ?1")
      .bind(TA)
      .run();
    for (const [i, status] of ["published", "archived", "draft"].entries())
      await env.DB.prepare(
        "INSERT INTO galleries (id, drive_folder_id, slug, title, status, tenant_id) VALUES (?1, ?2, ?3, 'T', ?4, ?5)",
      )
        .bind(`g${i}`, `f${i}`, `s${i}`, status, TA)
        .run();
    expect(await galleryCount(multi, TA)).toBe(3);
    expect(await galleryCap(multi, TA)).toBe(2);
    expect(await galleryUsage(multi, TA)).toEqual({ count: 3, max: 2 });
    expect((await list()).tenants.find((t) => t.id === TA)!.galleries).toBe(3);
    // deleting the archived one frees a place
    await env.DB.prepare("DELETE FROM galleries WHERE id = 'g1'").run();
    expect(await galleryUsage(multi, TA)).toEqual({ count: 2, max: 2 });
  });
});

describe("T7.8 create", () => {
  it("creates a tenant with the defaults and shows it", async () => {
    const r = await act({
      intent: "create",
      name: "  Acme Photo ",
      subdomain: "ACME",
    });
    expect(r).toMatchObject({ intent: "create", ok: true });
    const t = (await bySub("acme"))!;
    expect(t).toMatchObject({
      name: "Acme Photo",
      locale: "es",
      max_galleries: null,
      custom_host: null,
    });
    expect(t.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(typeof t.timezone).toBe("string");
    expect(await admins(t.id as string)).toEqual([]);
  });

  it.each([
    ["empty subdomain", { name: "X", subdomain: "" }, "subdomain"],
    ["reserved subdomain", { name: "X", subdomain: "www" }, "subdomain"],
    ["reserved admin", { name: "X", subdomain: "Admin" }, "subdomain"],
    ["suffix", { name: "X", subdomain: "x.shots.ar" }, "subdomain"],
    ["unicode", { name: "X", subdomain: "caf\u00e9" }, "subdomain"],
    ["punycode", { name: "X", subdomain: "xn--caf-dma" }, "subdomain"],
    ["port", { name: "X", subdomain: "x:80" }, "subdomain"],
    ["trailing dot", { name: "X", subdomain: "x." }, "subdomain"],
    ["blank name", { name: "   ", subdomain: "okay" }, "name"],
    [
      "control chars in the name",
      { name: "a\u0000b", subdomain: "okay" },
      "name",
    ],
    ["name over 60", { name: "n".repeat(61), subdomain: "okay" }, "name"],
  ])(
    "refuses %s with a field error and creates nothing",
    async (_n, body, field) => {
      const before = await snapshot();
      const r = await act({ intent: "create", ...body });
      expect(r.ok).toBe(false);
      expect(r.fieldErrors?.[field]).toBeTruthy();
      expect(r.fieldErrors?.[field]).not.toMatch(/^admin\./);
      expect(await snapshot()).toBe(before);
    },
  );

  it("a subdomain already used (any case), tenant #1's included, is refused", async () => {
    for (const sub of ["alpha", "ALPHA", "studio"]) {
      const r = await act({ intent: "create", name: "Dup", subdomain: sub });
      expect(r.ok, sub).toBe(false);
      expect(r.fieldErrors?.subdomain).toBeTruthy();
    }
    expect(
      (await env.DB.prepare("SELECT COUNT(*) AS n FROM tenants").first<{
        n: number;
      }>())!.n,
    ).toBe(3);
  });

  it("a subdomain whose host is another tenant's custom_host is refused", async () => {
    await env.DB.prepare(
      "UPDATE tenants SET custom_host = 'acme.shots.ar' WHERE id = ?1",
    )
      .bind(TA)
      .run();
    const r = await act({ intent: "create", name: "Acme", subdomain: "acme" });
    expect(r.ok).toBe(false);
    expect(await bySub("acme")).toBeNull();
  });

  it("two creates of the same subdomain at once leave exactly one", async () => {
    const rs = await Promise.all([
      act({ intent: "create", name: "One", subdomain: "race" }),
      act({ intent: "create", name: "Two", subdomain: "race" }),
    ]);
    expect(rs.filter((r) => r.ok)).toHaveLength(1);
    expect(
      (await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM tenants WHERE subdomain = 'race'",
      ).first<{ n: number }>())!.n,
    ).toBe(1);
  });

  it("is refused when the deployment has no usable base domain", async () => {
    const noBase = { ...multi, TENANT_BASE_DOMAIN: " " } as Env;
    const r = await tenantsAction(
      await post(OWNER, { intent: "create", name: "N", subdomain: "nobase" }),
      noBase,
      TENANT_1_ID,
    );
    expect(r.ok).toBe(false);
    expect(await bySub("nobase")).toBeNull();
  });
});

describe("T7.8 edit", () => {
  const save = (id: string, o: Record<string, string> = {}) =>
    act({
      intent: "save",
      id,
      name: "Studio beta",
      subdomain: "beta",
      customHost: "",
      maxGalleries: "",
      ...o,
    });

  it("changes name, subdomain, custom host and cap together", async () => {
    const r = await save(TB, {
      name: " Beta Studio ",
      subdomain: "Beta2",
      customHost: "Photos.Beta.Example",
      maxGalleries: "12",
    });
    expect(r).toMatchObject({ ok: true, intent: "save", tenantId: TB });
    expect(await row(TB)).toMatchObject({
      name: "Beta Studio",
      subdomain: "beta2",
      custom_host: "photos.beta.example",
      max_galleries: 12,
    });
  });

  it("empty cap = none, 0 = a cap of zero, empty custom host = none", async () => {
    await save(TB, { customHost: "a.beta.example", maxGalleries: "5" });
    await save(TB, { maxGalleries: "0" });
    expect(await row(TB)).toMatchObject({
      max_galleries: 0,
      custom_host: null,
    });
    await save(TB, { maxGalleries: "" });
    expect((await row(TB))!.max_galleries).toBeNull();
  });

  it.each([
    ["negative cap", { maxGalleries: "-1" }, "maxGalleries"],
    ["decimal cap", { maxGalleries: "1.5" }, "maxGalleries"],
    ["text cap", { maxGalleries: "many" }, "maxGalleries"],
    [
      "custom host with a port",
      { customHost: "x.example.com:8443" },
      "customHost",
    ],
    [
      "custom host with a trailing dot",
      { customHost: "x.example.com." },
      "customHost",
    ],
    [
      "custom host with unicode",
      { customHost: "b\u00fccher.example" },
      "customHost",
    ],
    [
      "custom host under the base domain",
      { customHost: "x.shots.ar" },
      "customHost",
    ],
    ["custom host that is an IP", { customHost: "203.0.113.9" }, "customHost"],
    ["subdomain with the suffix", { subdomain: "beta.shots.ar" }, "subdomain"],
    ["reserved subdomain", { subdomain: "api" }, "subdomain"],
    ["blank name", { name: " " }, "name"],
  ])("refuses %s and changes NOTHING (all or none)", async (_n, o, field) => {
    const before = await snapshot();
    const r = await save(TB, { name: "Renamed", ...o });
    expect(r.ok).toBe(false);
    expect(r.fieldErrors?.[field]).toBeTruthy();
    expect(await snapshot()).toBe(before);
  });

  it("another tenant's subdomain or custom host is refused; its own is fine", async () => {
    await env.DB.prepare(
      "UPDATE tenants SET custom_host = 'taken.example.com' WHERE id = ?1",
    )
      .bind(TA)
      .run();
    expect(
      (await save(TB, { subdomain: "alpha" })).fieldErrors?.subdomain,
    ).toBeTruthy();
    expect((await save(TB, { subdomain: "ALPHA" })).ok).toBe(false);
    expect(
      (await save(TB, { customHost: "taken.example.com" })).fieldErrors
        ?.customHost,
    ).toBeTruthy();
    expect((await save(TB, { customHost: "TAKEN.example.com" })).ok).toBe(
      false,
    );
    expect(
      (await save(TB, { subdomain: "beta", customHost: "mine.example.com" }))
        .ok,
    ).toBe(true);
    expect((await save(TB, { customHost: "mine.example.com" })).ok).toBe(true);
  });

  it("a subdomain whose host another tenant holds as its custom_host is refused", async () => {
    await env.DB.prepare(
      "UPDATE tenants SET custom_host = 'gamma.shots.ar' WHERE id = ?1",
    )
      .bind(TA)
      .run();
    expect((await save(TB, { subdomain: "gamma" })).ok).toBe(false);
  });

  it("a save without the customHost or maxGalleries field is refused and changes nothing; only an empty string clears", async () => {
    await save(TB, { customHost: "b.example.com", maxGalleries: "7" });
    const before = await snapshot();
    for (const drop of ["customHost", "maxGalleries"]) {
      const body = {
        intent: "save",
        id: TB,
        name: "X",
        subdomain: "beta",
        customHost: "",
        maxGalleries: "",
      } as Record<string, string>;
      delete body[drop];
      expect((await act(body)).ok, drop).toBe(false);
    }
    expect(await snapshot()).toBe(before);
  });

  it("an unknown tenant is a 404, an id of the wrong shape too", async () => {
    for (const id of [
      "00000000-0000-4000-8000-0000000000ff",
      "x",
      "",
      "' OR 1=1 --",
    ])
      expect(await status(save(id)), id).toBe(404);
  });

  it("tenant #1: name, subdomain and cap change; its custom host (the legacy-key host) does not", async () => {
    const before = (await row(TENANT_1_ID))!;
    const r = await save(TENANT_1_ID, {
      name: "Owner",
      subdomain: "mine",
      customHost: "other.example.com",
      maxGalleries: "",
    });
    expect(r.ok).toBe(false);
    expect(r.fieldErrors?.customHost).toBeTruthy();
    expect((await row(TENANT_1_ID))!.custom_host).toBe(before.custom_host);
    const ok = await save(TENANT_1_ID, {
      name: "Owner",
      subdomain: "mine",
      customHost: String(before.custom_host),
      maxGalleries: "",
    });
    expect(ok.ok).toBe(true);
    expect(await row(TENANT_1_ID)).toMatchObject({
      name: "Owner",
      subdomain: "mine",
      custom_host: before.custom_host,
    });
  });

  it("the new subdomain resolves at once in this isolate and the old one stops", async () => {
    expect((await resolveTenant(multi, "beta.shots.ar")) !== "unknown").toBe(
      true,
    );
    await save(TB, { subdomain: "bravo", customHost: "b.example.net" });
    expect(await resolveTenant(multi, "beta.shots.ar")).toBe("unknown");
    const hit = await resolveTenant(multi, "bravo.shots.ar");
    expect(hit !== "unknown" && "tenant" in hit && hit.tenant.id).toBe(TB);
    const host = await resolveTenant(multi, "b.example.net");
    expect(host !== "unknown" && "tenant" in host && host.tenant.id).toBe(TB);
  });
});

describe("T7.8 tenant admins", () => {
  it("adds an email folded like T7.4, is idempotent, and rejects junk", async () => {
    expect(
      (await act({ intent: "adminAdd", id: TB, email: "  New@B.Test " })).ok,
    ).toBe(true);
    expect(
      (await act({ intent: "adminAdd", id: TB, email: "new@b.test" })).ok,
    ).toBe(true);
    expect(await admins(TB)).toEqual(["bob@b.test", "new@b.test"]);
    for (const bad of [
      "",
      "nope",
      "a@b",
      "x@y.z,w@y.z",
      "a b@c.de",
      `${"a".repeat(250)}@x.test`,
    ]) {
      const r = await act({ intent: "adminAdd", id: TB, email: bad });
      expect(r.ok, bad).toBe(false);
      expect(r.fieldErrors?.email, bad).toBeTruthy();
    }
    expect(await admins(TB)).toEqual(["bob@b.test", "new@b.test"]);
  });

  it("adding to an unknown tenant is a 404 and writes nothing", async () => {
    expect(
      await status(
        act({
          intent: "adminAdd",
          id: "00000000-0000-4000-8000-0000000000ff",
          email: "a@b.test",
        }),
      ),
    ).toBe(404);
    expect(
      (await env.DB.prepare("SELECT COUNT(*) AS n FROM tenant_admins").first<{
        n: number;
      }>())!.n,
    ).toBe(2);
  });

  it("the new admin is an admin of THAT tenant only, from the next request", async () => {
    await act({ intent: "adminAdd", id: TA, email: "carol@a.test" });
    const { isTenantAdmin } = await import("../app/lib/server/tenant-admin");
    expect(await isTenantAdmin(multi, TA, "carol@a.test")).toBe(true);
    expect(await isTenantAdmin(multi, TB, "carol@a.test")).toBe(false);
    expect(await isTenantAdmin(multi, TENANT_1_ID, "carol@a.test")).toBe(false);
  });

  it("removes an admin; removing the LAST admin of a tenant other than #1 is refused", async () => {
    await act({ intent: "adminAdd", id: TB, email: "two@b.test" });
    expect((await act({ intent: "adminRemove", id: TB, email: BOB })).ok).toBe(
      true,
    );
    expect(await admins(TB)).toEqual(["two@b.test"]);
    const last = await act({
      intent: "adminRemove",
      id: TB,
      email: "TWO@b.test",
    });
    expect(last.ok).toBe(false);
    expect(last.error).toBeTruthy();
    expect(await admins(TB)).toEqual(["two@b.test"]);
  });

  it("tenant #1's last row may go (ADMIN_EMAIL keeps the owner in)", async () => {
    expect(
      (await act({ intent: "adminRemove", id: TENANT_1_ID, email: ALICE })).ok,
    ).toBe(true);
    expect(await admins(TENANT_1_ID)).toEqual([]);
    expect((await list(OWNER)).tenants.length).toBe(3);
  });

  it("removing an email that is not an admin says so and changes nothing", async () => {
    const r = await act({
      intent: "adminRemove",
      id: TB,
      email: "ghost@b.test",
    });
    expect(r.ok).toBe(false);
    expect(await admins(TB)).toEqual([BOB]);
  });

  it("two removals at once can never leave a tenant without an admin", async () => {
    await act({ intent: "adminAdd", id: TB, email: "two@b.test" });
    const rs = await Promise.all([
      act({ intent: "adminRemove", id: TB, email: BOB }),
      act({ intent: "adminRemove", id: TB, email: "two@b.test" }),
    ]);
    expect((await admins(TB)).length).toBe(1);
    expect(rs.filter((r) => r.ok)).toHaveLength(1);
  });

  it("an email of tenant A cannot be removed through tenant B's id", async () => {
    await act({ intent: "adminAdd", id: TA, email: "a1@a.test" });
    await act({ intent: "adminAdd", id: TA, email: "a2@a.test" });
    const r = await act({ intent: "adminRemove", id: TB, email: "a1@a.test" });
    expect(r.ok).toBe(false);
    expect(await admins(TA)).toEqual(["a1@a.test", "a2@a.test"]);
  });
});

describe("T7.8 delete tenant (the resumable steps behind the form)", () => {
  const del = (o: Record<string, string> = {}) =>
    act({ intent: "delete", id: TA, confirm: "alpha", ...o });

  it("refuses tenant #1, a wrong or missing subdomain and an unknown id; nothing is deleted", async () => {
    await seedTenant(TA, "a");
    const before = await countAll(TA);
    for (const o of [
      { confirm: "" },
      { confirm: "beta" },
      { confirm: "ALPHA" },
      { confirm: "alpha.shots.ar" },
    ]) {
      const r = await del(o);
      expect(r.ok, JSON.stringify(o)).toBe(false);
      expect(r.fieldErrors?.confirm).toBeTruthy();
    }
    const owner = await act({
      intent: "delete",
      id: TENANT_1_ID,
      confirm: "studio",
    });
    expect(owner.ok).toBe(false);
    expect(await row(TENANT_1_ID)).not.toBeNull();
    expect(await status(del({ id: "not-a-uuid" }))).toBe(404);
    expect(await countAll(TA)).toEqual(before);
    expect(await row(TA)).not.toBeNull();
  });

  it("runs the steps with a progress summary until done, and leaves the other tenant whole", async () => {
    await seedTenant(TA, "a");
    await seedTenant(TB, "b");
    await putObjects(TA, 30);
    await putObjects(TB, 3);
    const beforeB = await countAll(TB);
    let totals = "";
    let last: TenantsActionResult | undefined;
    for (let i = 0; i < 50; i++) {
      last = await del(totals ? { totals } : {});
      expect(last.ok).toBe(true);
      totals = JSON.stringify(last.del!.totals);
      if (last.del!.done) break;
    }
    expect(last!.del!.done).toBe(true);
    expect(last!.del!.totals.objects).toBe(30);
    expect(last!.del!.totals.rows).toBeGreaterThan(10);
    expect(last!.del!.totals.steps).toBeGreaterThanOrEqual(1);
    expect(await row(TA)).toBeNull();
    expect(await countAll(TB)).toEqual(beforeB);
    expect(await listAll(`t/${TB}/`)).toHaveLength(3);
    expect(await listAll(`t/${TA}/`)).toEqual([]);
  });

  it("garbage in the posted totals is ignored, never trusted", async () => {
    const r = await del({
      totals: '{"rows":-5,"objects":"x","steps":1e999,"extra":1}',
    });
    expect(r.ok).toBe(true);
    expect(r.del!.totals.rows).toBeGreaterThanOrEqual(0);
    expect(Object.keys(r.del!.totals).sort()).toEqual([
      "objects",
      "rows",
      "steps",
    ]);
    expect(Number.isSafeInteger(r.del!.totals.steps)).toBe(true);
  });

  it("deleting a tenant that is already gone is done, not an error", async () => {
    await del();
    const again = await del();
    expect(again).toMatchObject({ ok: true, del: { done: true } });
  });

  it("a failing bucket gives a generic message (no key, no id, no detail) and the same call resumes later", async () => {
    await putObjects(TA, 3);
    let fail = true;
    const cache = new Proxy(env.CACHE, {
      get(t, p) {
        const v = (t as never)[p];
        if (p === "delete" && fail)
          return async () => {
            fail = false;
            throw new Error(`boom t/${TA}/obj-1 secret-detail`);
          };
        return typeof v === "function"
          ? (v as (...a: unknown[]) => unknown).bind(t)
          : v;
      },
    });
    const flaky = { ...multi, CACHE: cache } as Env;
    const r = await tenantsAction(
      await post(OWNER, { intent: "delete", id: TA, confirm: "alpha" }),
      flaky,
      TENANT_1_ID,
    );
    expect(r.ok).toBe(false);
    // The answer names the tenant only in `tenantId` (the id the owner posted); the texts carry nothing.
    const { tenantId, ...rest } = r;
    expect(tenantId).toBe(TA);
    const text = JSON.stringify(rest);
    for (const leak of ["boom", "secret-detail", TA, "t/", "obj-1"])
      expect(text).not.toContain(leak);
    const again = await tenantsAction(
      await post(OWNER, { intent: "delete", id: TA, confirm: "alpha" }),
      flaky,
      TENANT_1_ID,
    );
    expect(again.ok).toBe(true);
  });

  it("one request stays inside the Free limits: at most 45 D1 queries + R2 calls, admin check included", async () => {
    await seedTenant(TA, "a");
    await putObjects(TA, 20);
    let calls = 0;
    const counted = observePrepares(multi, () => calls++);
    const cache = new Proxy(env.CACHE, {
      get(t, p) {
        const v = (t as never)[p];
        if (p === "list" || p === "delete")
          return (...a: unknown[]) => {
            calls++;
            return (v as (...x: unknown[]) => unknown).apply(t, a);
          };
        return typeof v === "function"
          ? (v as (...a: unknown[]) => unknown).bind(t)
          : v;
      },
    });
    const e = { ...counted, CACHE: cache } as Env;
    for (let i = 0; i < 20; i++) {
      calls = 0;
      const r = await tenantsAction(
        await post(OWNER, { intent: "delete", id: TA, confirm: "alpha" }),
        e,
        TENANT_1_ID,
      );
      expect(calls).toBeLessThanOrEqual(45);
      if (r.del?.done) break;
    }
    expect(await row(TA)).toBeNull();
  });
});
