import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb, schema } from "../app/db";
import { TENANT_1_ID as T1 } from "../app/lib/constants";
import { setupAction, setupData } from "../app/routes/admin.setup";
import { clearCache } from "./support/cache";
import { migrateDb, resetTables } from "./support/d1";
import { recordR2 } from "./support/r2-recorder";
import { ensureTenantB, T2 } from "./support/tenant-public";

/** T7.3: the admin intents 'r2Copy' / 'r2DeleteLegacy' on /admin/setup (Mantenimiento). */
const G = "aaaaaaaa-0000-4000-8000-00000000000a";
const pid = (n: number) =>
  `aaaaaaaa-1111-4111-8111-${n.toString(16).padStart(12, "0")}`;
const base = { ...env, DRIVE_MODE: "mock", ALLOW_DEV_ADMIN: "1" } as Env;
const post = (fields: Record<string, string>, headers: HeadersInit = {}) =>
  new Request("http://localhost/admin/setup", {
    method: "POST",
    headers,
    body: new URLSearchParams(fields),
  });

beforeAll(async () => {
  await migrateDb();
  await ensureTenantB();
});
beforeEach(async () => {
  await resetTables("settings", "photos", "galleries");
  await clearCache();
  await getDb(env).insert(schema.galleries).values({
    id: G,
    tenantId: T1,
    driveFolderId: "f",
    slug: "g",
    title: "G",
    status: "published",
  });
  for (let n = 1; n <= 4; n++) {
    await getDb(env)
      .insert(schema.photos)
      .values({
        id: pid(n),
        tenantId: T1,
        galleryId: G,
        baseName: "b" + n,
        driveHighresId: "h",
      });
    await env.CACHE.put(`${pid(n)}/thumb`, "x".repeat(n));
  }
});

async function run(intent: string, extra: Record<string, string> = {}) {
  let fields: Record<string, string> = { intent, ...extra };
  for (let i = 0; i < 100; i++) {
    const r = await setupAction(post(fields), base, T1);
    if (!r.legacy || r.legacy.cursor === null) return r;
    fields = {
      intent,
      ...extra,
      cursor: r.legacy.cursor,
      totals: JSON.stringify(r.legacy.totals),
    };
  }
  throw new Error("did not finish");
}

describe("T7.3 admin intents r2Copy / r2DeleteLegacy", () => {
  it("need the admin login and refuse cross-site posts, before any R2 call", async () => {
    const rec = recordR2(env.CACHE);
    const e = { ...base, CACHE: rec.bucket } as Env;
    await expect(
      setupAction(
        post({ intent: "r2Copy" }),
        { ...e, ALLOW_DEV_ADMIN: "0" } as Env,
        T1,
      ),
    ).rejects.toMatchObject({ status: 401 });
    await expect(
      setupAction(
        post(
          { intent: "r2DeleteLegacy", confirm: "1" },
          { "Sec-Fetch-Site": "cross-site", Origin: "https://evil.example" },
        ),
        e,
        T1,
      ),
    ).rejects.toMatchObject({ status: 403 });
    expect(rec.calls).toEqual([]);
  });

  it("copy walks to the end and reports numbers only (never a key)", async () => {
    const r = await run("r2Copy");
    expect(r).toMatchObject({ intent: "r2Copy", ok: true });
    expect(r.legacy).toMatchObject({ phase: "copy", done: true, cursor: null });
    expect(r.legacy?.totals).toMatchObject({
      copied: 4,
      skipped: 0,
      failed: 0,
    });
    const text = JSON.stringify(r);
    expect(text).not.toContain(T1);
    expect(text).not.toContain("aaaaaaaa-1111");
    expect(text).not.toContain("t/");
    const again = await run("r2Copy");
    expect(again.legacy?.totals).toMatchObject({ copied: 0, skipped: 4 });
  });

  it("delete needs confirm=1 and removes only copied legacy keys", async () => {
    await run("r2Copy");
    await env.CACHE.put(`${pid(9)}/thumb`, "uncopied");
    const unconfirmed = await setupAction(
      post({ intent: "r2DeleteLegacy" }),
      base,
      T1,
    );
    expect(unconfirmed.ok).toBe(false);
    expect((await env.CACHE.list()).objects).toHaveLength(9);
    const r = await run("r2DeleteLegacy", { confirm: "1" });
    expect(r.ok).toBe(true);
    expect(r.legacy).toMatchObject({ phase: "delete", done: true });
    expect(r.legacy?.totals).toMatchObject({ deleted: 4, kept: 1, failed: 0 });
    expect(
      (await env.CACHE.list()).objects
        .map((o) => o.key)
        .filter((k) => !k.startsWith("t/")),
    ).toEqual([`${pid(9)}/thumb`]);
  });

  it("a tenant other than #1 is refused with no R2 call", async () => {
    const rec = recordR2(env.CACHE);
    const e = { ...base, CACHE: rec.bucket } as Env;
    for (const intent of ["r2Copy", "r2DeleteLegacy"]) {
      const r = await setupAction(post({ intent, confirm: "1" }), e, T2);
      expect(r.ok).toBe(false);
    }
    expect(rec.calls).toEqual([]);
  });

  it("garbage cursor and totals are sanitised; a failing bucket gives a generic error", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const bad = await setupAction(
      post({ intent: "r2Copy", cursor: "zzz" }),
      base,
      T1,
    );
    expect(bad.ok).toBe(false);
    const boom = {
      list: async () => {
        throw new Error("secret internal detail r2://bucket");
      },
    } as unknown as R2Bucket;
    const r = await setupAction(
      post({ intent: "r2Copy", totals: '{"copied":-4,"failed":"x"}' }),
      { ...base, CACHE: boom } as Env,
      T1,
    );
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toMatch(/secret|bucket/);
    vi.restoreAllMocks();
  });

  it("the setup page offers the section to tenant #1 only", async () => {
    const d1 = await setupData(
      new Request("http://localhost/admin/setup"),
      base,
      T1,
    );
    const d2 = await setupData(
      new Request("http://localhost/admin/setup"),
      base,
      T2,
    );
    expect(d1.legacyKeys).toBe(true);
    expect(d2.legacyKeys).toBe(false);
  });
});
