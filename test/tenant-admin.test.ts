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
import { isAdmin, requireAdmin } from "../app/lib/server/auth";
import { adminAction } from "../app/lib/server/admin";
import { adminAssetResponse } from "../app/lib/server/admin-assets";
import { meterD1 } from "../app/lib/server/d1-meter";
import {
  clearTenantCache,
  resolveTenant,
} from "../app/lib/server/tenant-resolve";
import { accessEnv, installAccess } from "./support/access-jwt";
import { migrateDb } from "./support/d1";

const T2 = "00000000-0000-4000-8000-0000000000b2";
const OWNER = "Admin@Example.com"; // ADMIN_EMAIL of the test env
const ALICE = "alice@a.test"; // admin of tenant #1 (row)
const BOB = "bob@b.test"; // admin of tenant 2 (row)
const BOTH = "both@x.test"; // admin of both
const multi = {
  ...env,
  ...accessEnv,
  DRIVE_MODE: "google",
  TENANT_BASE_DOMAIN: "shots.ar",
} as Env;
const legacy = { ...env, ...accessEnv, DRIVE_MODE: "google" } as Env;
const A = "https://studio.shots.ar/admin";
const B = "https://dos.shots.ar/admin";

let access: Awaited<ReturnType<typeof installAccess>>;

async function setRows(rows: [string, string][]) {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM tenant_admins"),
    ...rows.map(([e, t]) =>
      env.DB.prepare(
        "INSERT INTO tenant_admins (email, tenant_id) VALUES (?, ?)",
      ).bind(e, t),
    ),
  ]);
}
const rejected = async (p: Promise<unknown>) => {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(Response);
  expect((e as Response).status).toBe(401);
  expect(await (e as Response).text()).toBe("Unauthorized");
};

beforeAll(async () => {
  await migrateDb();
  await env.DB.prepare(
    "INSERT OR IGNORE INTO tenants (id, subdomain, name, timezone, locale) VALUES (?, 'dos', 'Dos', 'UTC', 'es')",
  )
    .bind(T2)
    .run();
});
beforeEach(async () => {
  clearTenantCache();
  access = await installAccess();
  await setRows([
    [ALICE, TENANT_1_ID],
    [BOB, T2],
    [BOTH, TENANT_1_ID],
    [BOTH, T2],
  ]);
});
afterEach(() => vi.unstubAllGlobals());

describe("T7.4 admin per tenant: who is admin where", () => {
  it("a tenant_admins row makes the email admin of that tenant only", async () => {
    await requireAdmin(await access.as(A, ALICE), multi, TENANT_1_ID);
    await requireAdmin(await access.as(B, BOB), multi, T2);
    await rejected(requireAdmin(await access.as(B, ALICE), multi, T2));
    await rejected(requireAdmin(await access.as(A, BOB), multi, TENANT_1_ID));
  });
  it("an admin of both tenants is admin on both", async () => {
    await requireAdmin(await access.as(A, BOTH), multi, TENANT_1_ID);
    await requireAdmin(await access.as(B, BOTH), multi, T2);
  });
  it("A's JWT replayed on B's host (header and cookie path) is the same 401", async () => {
    await rejected(requireAdmin(await access.as(B, ALICE), multi, T2));
    await rejected(requireAdmin(await access.asCookie(B, ALICE), multi, T2));
    await requireAdmin(await access.asCookie(A, ALICE), multi, TENANT_1_ID);
  });
  it("case and surrounding whitespace of the email do not matter", async () => {
    await requireAdmin(
      await access.as(A, "  ALICE@A.Test "),
      multi,
      TENANT_1_ID,
    );
    await requireAdmin(
      await access.asCookie(A, " Alice@A.TEST \t"),
      multi,
      TENANT_1_ID,
    );
  });
  it.each([
    "",
    "   ",
    "alice@a.test x",
    "%",
    "alice@%",
    "_lice@a.test",
    "alice@a.test,bob@b.test",
  ])("a blank or malformed email (%j) is nobody", async (email) => {
    await rejected(requireAdmin(await access.as(A, email), multi, TENANT_1_ID));
    await rejected(
      requireAdmin(await access.asCookie(A, email), multi, TENANT_1_ID),
    );
  });
  it("an email claim with a NUL or newline never matches a row", async () => {
    await rejected(
      requireAdmin(
        await access.asCookie(A, "alice@a.test\u0000"),
        multi,
        TENANT_1_ID,
      ),
    );
    await rejected(
      requireAdmin(
        await access.asCookie(A, "alice@a.test\nx"),
        multi,
        TENANT_1_ID,
      ),
    );
  });
  it("an email longer than a row can hold is nobody", async () => {
    await rejected(
      requireAdmin(
        await access.asCookie(A, `${"a".repeat(300)}@a.test`),
        multi,
        TENANT_1_ID,
      ),
    );
  });
  it("no JWT, a header only, or a JWT whose email differs from the header is nobody", async () => {
    await rejected(
      requireAdmin(
        new Request(A, {
          headers: { "Cf-Access-Authenticated-User-Email": ALICE },
        }),
        multi,
        TENANT_1_ID,
      ),
    );
    await rejected(requireAdmin(new Request(A), multi, TENANT_1_ID));
    const jwt = await access.jwtFor(ALICE);
    await rejected(
      requireAdmin(
        new Request(A, {
          headers: {
            "Cf-Access-Authenticated-User-Email": BOB,
            "Cf-Access-Jwt-Assertion": jwt,
          },
        }),
        multi,
        TENANT_1_ID,
      ),
    );
  });
  it("a blank or missing tenant id is no admin, whoever signs in", async () => {
    for (const t of ["", "  ", undefined as unknown as string]) {
      await rejected(requireAdmin(await access.as(A, BOTH), multi, t));
      expect(await isAdmin(await access.as(A, OWNER), multi, t)).toBe(false);
    }
  });
  it("an unknown tenant id is no admin (no row, not the owner)", async () => {
    const ghost = "00000000-0000-4000-8000-00000000ffff";
    await rejected(requireAdmin(await access.as(A, BOTH), multi, ghost));
    await rejected(requireAdmin(await access.as(A, OWNER), multi, ghost));
  });
  it("removing the row takes effect on the next request", async () => {
    await requireAdmin(await access.as(B, BOB), multi, T2);
    await env.DB.prepare("DELETE FROM tenant_admins WHERE email = ?")
      .bind(BOB)
      .run();
    await rejected(requireAdmin(await access.as(B, BOB), multi, T2));
  });
  describe("a D1 error on the tenant_admins lookup", () => {
    const throwing = {
      ...multi,
      DB: {
        prepare() {
          throw new Error("D1 down");
        },
      },
    } as unknown as Env;
    const rejecting = {
      ...multi,
      DB: {
        prepare: () => ({
          bind: () => ({ first: () => Promise.reject(new Error("x")) }),
        }),
      },
    } as unknown as Env;
    const unavailable = async (p: Promise<unknown>) => {
      const e = await p.then(
        () => null,
        (x: unknown) => x,
      );
      expect(e).toBeInstanceOf(Response);
      expect((e as Response).status).toBe(503);
      expect((e as Response).headers.get("Cache-Control")).toBe("no-store");
      expect(await (e as Response).text()).not.toContain("alice");
    };
    it.each([
      ["throwing prepare", throwing],
      ["rejecting query", rejecting],
    ])(
      "is a 503 (never admin, never a 401) for a row admin: %s",
      async (_n, e) => {
        await unavailable(
          requireAdmin(await access.as(A, ALICE), e, TENANT_1_ID),
        );
        await unavailable(isAdmin(await access.as(A, ALICE), e, TENANT_1_ID));
        await unavailable(requireAdmin(await access.asCookie(B, BOB), e, T2));
      },
    );
    it("is not remembered as 'not admin': the next request with the DB back is admin", async () => {
      await unavailable(
        requireAdmin(await access.as(A, ALICE), throwing, TENANT_1_ID),
      );
      await requireAdmin(await access.as(A, ALICE), multi, TENANT_1_ID);
    });
    it("the bootstrap owner stays admin of tenant #1 with D1 down, and nobody else is let in on tenant 2", async () => {
      await requireAdmin(await access.as(A, OWNER), throwing, TENANT_1_ID);
      await unavailable(requireAdmin(await access.as(B, OWNER), throwing, T2));
    });
    it("no JWT is still a plain 401 with D1 down (no lookup was needed)", async () => {
      await rejected(requireAdmin(new Request(A), throwing, TENANT_1_ID));
    });
    it("/admin-assets/ answers 503 too, never the asset", async () => {
      const fetchAsset = vi.fn(async () => new Response("js"));
      const res = await adminAssetResponse(
        await access.as("https://studio.shots.ar/admin-assets/a-1.js", ALICE),
        { ...throwing, ASSETS: { fetch: fetchAsset } } as unknown as Env,
        TENANT_1_ID,
      );
      expect(res?.status).toBe(503);
      expect(fetchAsset).not.toHaveBeenCalled();
    });
  });
});

describe("T7.4 the legacy ADMIN_EMAIL bootstrap (migration 0028 seeds no admin)", () => {
  it("ADMIN_EMAIL is admin of tenant #1 with an empty tenant_admins, case-insensitively", async () => {
    await setRows([]);
    await requireAdmin(await access.as(A, OWNER), multi, TENANT_1_ID);
    await requireAdmin(
      await access.as(A, OWNER.toUpperCase()),
      multi,
      TENANT_1_ID,
    );
  });
  it("ADMIN_EMAIL grants nothing on tenant 2", async () => {
    await rejected(requireAdmin(await access.as(B, OWNER), multi, T2));
    await rejected(requireAdmin(await access.asCookie(B, OWNER), multi, T2));
  });
  it("tenant #1's admins are its rows UNION ADMIN_EMAIL", async () => {
    await requireAdmin(await access.as(A, OWNER), multi, TENANT_1_ID);
    await requireAdmin(await access.as(A, ALICE), multi, TENANT_1_ID);
  });
  it("a tenant_admins row of the owner on tenant 2 is what grants tenant 2", async () => {
    await setRows([[OWNER.toLowerCase(), T2]]);
    await requireAdmin(await access.as(B, OWNER), multi, T2);
  });
  it("a blank ADMIN_EMAIL grants nobody (not even a blank email)", async () => {
    await setRows([]);
    const blank = { ...multi, ADMIN_EMAIL: "  " } as Env;
    await rejected(requireAdmin(await access.as(A, ""), blank, TENANT_1_ID));
    await rejected(requireAdmin(await access.as(A, ALICE), blank, TENANT_1_ID));
  });
  it("legacy mode (TENANT_BASE_DOMAIN unset) is the old check: ADMIN_EMAIL only, tenant_admins ignored, no query", async () => {
    const m = meterD1(legacy);
    await requireAdmin(await access.as(A, OWNER), m.env, TENANT_1_ID);
    await rejected(requireAdmin(await access.as(A, ALICE), m.env, TENANT_1_ID));
    await rejected(requireAdmin(await access.as(A, BOB), m.env, TENANT_1_ID));
    expect(m.used()).toBe(0);
  });
});

describe("T7.4 D1 cost", () => {
  it("one lookup for a row admin, however many checks the request makes", async () => {
    const m = meterD1(multi);
    const req = await access.as(A, ALICE);
    await requireAdmin(req, m.env, TENANT_1_ID);
    await adminAction(req, m.env, TENANT_1_ID);
    expect(await isAdmin(req, m.env, TENANT_1_ID)).toBe(true);
    expect(m.used()).toBe(1);
  });
  it("the bootstrap owner on tenant #1 costs no query", async () => {
    const m = meterD1(multi);
    await requireAdmin(await access.as(A, OWNER), m.env, TENANT_1_ID);
    expect(m.used()).toBe(0);
  });
  it("a refusal costs at most one lookup; no JWT costs none", async () => {
    const m = meterD1(multi);
    await rejected(requireAdmin(await access.as(B, ALICE), m.env, T2));
    expect(m.used()).toBe(1);
    const m2 = meterD1(multi);
    await rejected(requireAdmin(new Request(B), m2.env, T2));
    expect(m2.used()).toBe(0);
  });
  it("the verdict of one request is per tenant (same Request, other tenant, asked again)", async () => {
    const req = await access.as(A, ALICE);
    expect(await isAdmin(req, multi, TENANT_1_ID)).toBe(true);
    expect(await isAdmin(req, multi, T2)).toBe(false);
  });
});

describe("T7.4 forged hosts never move an admin to another tenant", () => {
  const variants = [
    "https://dos.shots.ar/admin",
    "https://DOS.shots.ar/admin",
    "https://dos.shots.ar./admin",
    "https://dos.shots.ar:443/admin",
    "https://dos.shots.ar:8443/admin",
    "https://dos.shots.ar.evil.test/admin",
    "https://dos.shots.ar@studio.shots.ar/admin",
    "https://studio.shots.ar/admin",
    "https://evil.test/admin",
  ];
  it.each(variants)(
    "Alice (tenant #1 only) is admin on %s only if it is tenant #1",
    async (url) => {
      const r = await resolveTenant(multi, new URL(url).host);
      if (typeof r === "string") return; // no tenant at all: the gate answers 404
      expect(
        await isAdmin(await access.as(url, ALICE), multi, r.tenant.id),
      ).toBe(r.tenant.id === TENANT_1_ID);
    },
  );
  it("X-Forwarded-Host and a Host header naming tenant #1 do not change the tenant of dos.shots.ar", async () => {
    const req = await access.as(B, ALICE, {
      headers: {
        "X-Forwarded-Host": "studio.shots.ar",
        "X-Original-Host": "studio.shots.ar",
      },
    });
    const r = await resolveTenant(multi, new URL(req.url).host);
    expect(r).toMatchObject({ tenant: { id: T2 } });
    expect(await isAdmin(req, multi, T2)).toBe(false);
  });
});

describe("T7.4 /admin-assets/*", () => {
  const assets = {
    fetch: vi.fn(async () => new Response("js", { status: 200 })),
  };
  const withAssets = { ...multi, ASSETS: assets } as unknown as Env;
  const U = (host: string) => `https://${host}/admin-assets/a-1.js`;
  beforeEach(() => assets.fetch.mockClear());

  it("serves a row admin of the Host's tenant", async () => {
    const res = await adminAssetResponse(
      await access.as(U("dos.shots.ar"), BOB),
      withAssets,
      T2,
    );
    expect(res?.status).toBe(200);
  });
  it("the admin of another tenant, and the owner on tenant 2, get the bare 404 and the asset is never fetched", async () => {
    for (const email of [ALICE, OWNER]) {
      const res = await adminAssetResponse(
        await access.as(U("dos.shots.ar"), email),
        withAssets,
        T2,
      );
      expect(res?.status).toBe(404);
      expect(await res?.text()).toBe("Not found");
    }
    expect(assets.fetch).not.toHaveBeenCalled();
  });
  it("is the same answer as an anonymous visitor", async () => {
    const anon = await adminAssetResponse(
      new Request(U("dos.shots.ar")),
      withAssets,
      T2,
    );
    const other = await adminAssetResponse(
      await access.as(U("dos.shots.ar"), ALICE),
      withAssets,
      T2,
    );
    expect(other?.status).toBe(anon?.status);
    expect(await other?.text()).toBe(await anon?.text());
    expect([...(other?.headers ?? [])]).toEqual([...(anon?.headers ?? [])]);
  });
});
