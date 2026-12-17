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
import { tenantsAction } from "../../app/lib/server/admin-tenants";
import { deleteTenantStep } from "../../app/lib/server/tenant-delete";
import { observePrepares } from "../../app/lib/server/tenant-db";
import { clearTenantCache } from "../../app/lib/server/tenant-resolve";
import { accessEnv, installAccess } from "../support/access-jwt";
import { migrateDb, resetTables } from "../support/d1";
import { fakeBucket } from "../support/fake-r2";
import {
  addPhotos,
  addTenant,
  seedTenant,
  TA,
  TB,
} from "../support/tenant-seed";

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
  await addTenant(TA, "alpha");
  await addTenant(TB, "beta");
  await seedTenant(TA, "a");
  await seedTenant(TB, "b");
});
afterEach(() => vi.unstubAllGlobals());

describe("T7.8 adversary: the whole route request stays inside 50 subrequests", () => {
  it("a delete POST (gate + step) makes <= 50 D1 queries + R2 calls + fetches", async () => {
    await addPhotos(TA, "a", 4000);
    const fake = fakeBucket(0);
    for (let i = 0; i < 12500; i++)
      fake.live.add(`t/${TA}/o/${String(i).padStart(5, "0")}`);
    let d1 = 0;
    const base = observePrepares(
      {
        ...env,
        ...accessEnv,
        DRIVE_MODE: "google",
        TENANT_BASE_DOMAIN: "shots.ar",
      } as Env,
      () => d1++,
    );
    const e = { ...base, CACHE: fake.bucket } as unknown as Env;
    let worst = 0;
    for (let i = 0; i < 100; i++) {
      d1 = 0;
      const f0 = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls
        .length;
      const c0 = fake.calls.list + fake.calls.delete;
      const req = await access.as(
        "https://studio.shots.ar/admin/tenants",
        "admin@example.com",
        {
          method: "POST",
          body: new URLSearchParams({
            intent: "delete",
            id: TA,
            confirm: "alpha",
          }),
        },
      );
      const r = await tenantsAction(req, e, TENANT_1_ID);
      const total =
        d1 +
        fake.calls.list +
        fake.calls.delete -
        c0 +
        ((fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.length - f0);
      worst = Math.max(worst, total);
      if (r.del?.done) break;
    }
    expect(worst).toBeLessThanOrEqual(50);
  });
});

describe("T7.8 adversary: nothing of the tenant survives a reported done", () => {
  it("an R2 object written after the prefix was swept but before the tenants row goes is not left behind", async () => {
    const real = env.CACHE;
    let injected = false;
    const cache = new Proxy(real, {
      get(t, p) {
        if (p === "list")
          return async (o: R2ListOptions) => {
            const page = await t.list(o);
            if (page.objects.length === 0 && !injected) {
              injected = true;
              // a warm / visitor request already in flight writes its variant
              await t.put(`t/${TA}/late/thumb`, "x");
            }
            return page;
          };
        const v = (t as never)[p];
        return typeof v === "function"
          ? (v as (...a: unknown[]) => unknown).bind(t)
          : v;
      },
    }) as R2Bucket;
    const r = await deleteTenantStep({ DB: env.DB, CACHE: cache }, TA, "alpha");
    const left = (await real.list({ prefix: `t/${TA}/` })).objects.length;
    const gone = !(await env.DB.prepare("SELECT 1 FROM tenants WHERE id=?1")
      .bind(TA)
      .first());
    // done + tenant row gone + objects left = unreachable orphans forever
    expect(r.done && gone && left > 0).toBe(false);
  });
});

describe("T7.8 adversary: a step that can never finish says so", () => {
  it("a tenant row that is kept alive by an unknown child makes steps report no progress forever (the page would post them in a hot loop)", async () => {
    await env.DB.exec(
      "CREATE TABLE zz_future (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id))",
    );
    await env.DB.prepare("INSERT INTO zz_future VALUES ('x', ?1)")
      .bind(TA)
      .run();
    let stuck = 0;
    let thrown = false;
    try {
      for (let i = 0; i < 6; i++) {
        const r = await deleteTenantStep(env, TA, "alpha");
        if (!r.done && r.rows === 0 && r.objects === 0) stuck++;
      }
    } catch {
      thrown = true;
    } finally {
      await env.DB.exec("DROP TABLE zz_future");
    }
    // expected: after zero-progress steps the server signals "stuck" (error / flag)
    expect(thrown).toBe(true);
    expect(stuck).toBeLessThan(5);
  });
});
