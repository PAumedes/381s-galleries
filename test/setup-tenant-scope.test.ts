import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { TENANT_1_ID } from "../app/lib/constants";
import { getStudioName } from "../app/lib/server/admin";
import { getLogoVersions, serveLogo } from "../app/lib/server/logo";
import { warmProgress } from "../app/lib/server/warm";
import { setupAction, setupData } from "../app/routes/admin.setup";
import { clearCache } from "./support/cache";
import { migrateDb, resetTables } from "./support/d1";
import { PNG, multipart } from "./logo-fixtures";

/**
 * T7.2d adversary round: the setup page's own state (studio name, logos,
 * cache progress, orphan-sweep progress) belongs to the request's tenant.
 */
const T1 = TENANT_1_ID;
const T2 = "00000000-0000-4000-8000-000000000002";
const e = { ...env, DRIVE_MODE: "mock", ALLOW_DEV_ADMIN: "1" } as Env;
const BASE = "http://localhost";

const run = (s: string, ...b: unknown[]) =>
  env.DB.prepare(s)
    .bind(...b)
    .run();
const val = async (t: string, key: string) =>
  (
    await env.DB.prepare(
      "SELECT value FROM settings WHERE tenant_id = ?1 AND key = ?2",
    )
      .bind(t, key)
      .first<{ value: string }>()
  )?.value;
const post = (fields: Record<string, string>) =>
  new Request(`${BASE}/admin/setup`, {
    method: "POST",
    headers: { Origin: BASE, "Sec-Fetch-Site": "same-origin" },
    body: new URLSearchParams(fields),
  });
const upload = (t: string) =>
  setupAction(
    multipart({
      intent: "logo",
      variant: "on-light",
      file: { name: "logo.png", type: "image/png", data: PNG },
    }),
    e,
    t,
  );
const brandKeys = async () =>
  (await env.CACHE.list({ prefix: "brand/" })).objects.map((o) => o.key);

beforeAll(async () => {
  await migrateDb();
  await run("DROP INDEX IF EXISTS settings_key_idx");
  await run(
    "INSERT OR IGNORE INTO tenants (id, subdomain, name, timezone, locale) VALUES (?1, 'dos', 'Dos', 'UTC', 'es')",
    T2,
  );
});
beforeEach(async () => {
  await resetTables("photos", "galleries", "settings");
  await clearCache();
});

describe("T7.2d setup page: logos", () => {
  it("a logo uploaded by B is B's only", async () => {
    expect((await upload(T2)).ok).toBe(true);
    expect((await getLogoVersions(e, T2)).onLight).not.toBeNull();
    expect((await getLogoVersions(e, T1)).onLight).toBeNull();
    expect(await val(T1, "logo_on_light")).toBeUndefined();
    const res = await serveLogo(
      new Request(`${BASE}/brand/logo/on-light`),
      "on-light",
      e,
      T1,
    );
    expect(res.status).toBe(404);
  });

  it("the same file uploaded by both tenants gets two objects: B's reset leaves A's logo", async () => {
    await upload(T1);
    await upload(T2);
    expect(await brandKeys()).toHaveLength(2);
    await setupAction(post({ intent: "logoReset" }), e, T2);
    expect(await brandKeys()).toHaveLength(1);
    const a = await serveLogo(
      new Request(`${BASE}/brand/logo/on-light`),
      "on-light",
      e,
      T1,
    );
    expect(a.status).toBe(200);
  });

  it("tenant #1 keeps the pre-tenant R2 key (content hash only)", async () => {
    await upload(T1);
    const v = (await getLogoVersions(e, T1)).onLight!;
    expect(await brandKeys()).toEqual([`brand/logo-on-light-${v}`]);
    const hash = new Uint8Array(
      await crypto.subtle.digest("SHA-256", PNG as Uint8Array<ArrayBuffer>),
    );
    expect(v).toBe(
      [...hash.slice(0, 8)]
        .map((x) => x.toString(16).padStart(2, "0"))
        .join(""),
    );
  });
});

describe("T7.2d setup page: studio name and progress", () => {
  it("each tenant has its own studio name, the other's never shows", async () => {
    await setupAction(
      post({ intent: "studio", studioName: "Studio B" }),
      e,
      T2,
    );
    expect(await getStudioName(e, T2)).toBe("Studio B");
    expect(await getStudioName(e, T1)).not.toBe("Studio B");
    expect(await val(T1, "studio_name")).toBeUndefined();
  });

  it("warmProgress counts only the tenant's visible photos", async () => {
    for (const [t, g, n] of [
      [T1, "ga", 3],
      [T2, "gb", 1],
    ] as const) {
      await run(
        "INSERT INTO galleries (id, drive_folder_id, slug, title, status, tenant_id) VALUES (?1, ?2, ?1, ?1, 'published', ?3)",
        g,
        `f-${g}`,
        t,
      );
      for (let i = 0; i < n; i++)
        await run(
          "INSERT INTO photos (id, gallery_id, set_name, base_name, drive_highres_id, sort, tenant_id) VALUES (?1, ?2, '', ?3, ?4, ?5, ?6)",
          `${g}-p${i}`,
          g,
          `IMG_${i}`,
          `hr-${g}-${i}`,
          i,
          t,
        );
    }
    expect((await warmProgress(e, T1)).total).toBe(3);
    expect((await warmProgress(e, T2)).total).toBe(1);
    expect((await warmProgress(e, T2, "ga")).total).toBe(0);
  });
});

describe("T7.2d setup page: orphan sweep state", () => {
  const scan = (t: string, extra: Record<string, string> = {}) =>
    setupAction(post({ intent: "sweepScan", ...extra }), e, t);
  const del = (t: string) =>
    setupAction(post({ intent: "sweepDelete", confirm: "1" }), e, t);

  it("a finished scan of A does not unlock the delete for B", async () => {
    expect((await scan(T1)).sweep?.done).toBe(true);
    expect(await val(T1, "orphan_sweep_scanned")).toBeDefined();
    expect(await val(T2, "orphan_sweep_scanned")).toBeUndefined();
    const r = await del(T2);
    expect(r.ok).toBe(false);
    expect((await del(T1)).ok).toBe(true);
  });

  it("the scan of B writes B's rows only, and its delete clears only B's marker", async () => {
    await scan(T2);
    expect(await val(T2, "orphan_sweep_scanned")).toBeDefined();
    expect(await val(T1, "orphan_sweep_scanned")).toBeUndefined();
    await run(
      "INSERT INTO settings (tenant_id, key, value) VALUES (?1, 'orphan_sweep_scanned', ?2)",
      T1,
      new Date().toISOString(),
    );
    expect((await del(T2)).ok).toBe(true);
    expect(await val(T2, "orphan_sweep_scanned")).toBeUndefined();
    expect(await val(T1, "orphan_sweep_scanned")).toBeDefined();
  });

  it("a page that is not the last stores the next cursor in the scanning tenant's row", async () => {
    const paged = {
      ...e,
      CACHE: {
        list: async () => ({ objects: [], truncated: true, cursor: "c9" }),
      },
    } as unknown as Env;
    const res = await setupAction(post({ intent: "sweepScan" }), paged, T2);
    expect(res.sweep?.cursor).toBe("c9");
    expect(await val(T2, "orphan_sweep_next")).toBe("c9");
    expect(await val(T1, "orphan_sweep_next")).toBeUndefined();
  });

  it("a cursor stored for A does not let B's scan continue", async () => {
    await run(
      "INSERT INTO settings (tenant_id, key, value) VALUES (?1, 'orphan_sweep_next', 'c1')",
      T1,
    );
    await scan(T2, { cursor: "c1" }).catch(() => {});
    expect(await val(T2, "orphan_sweep_scanned")).toBeUndefined();
    expect(await val(T1, "orphan_sweep_next")).toBe("c1");
  });
});

describe("T7.2d setup page data", () => {
  it("shows B's own studio name, not A's", async () => {
    await run(
      "INSERT INTO settings (tenant_id, key, value) VALUES (?1, 'studio_name', 'Studio A')",
      T1,
    );
    await run(
      "INSERT INTO settings (tenant_id, key, value) VALUES (?1, 'studio_name', 'Studio B')",
      T2,
    );
    const b = await setupData(new Request(`${BASE}/admin/setup`), e, T2);
    expect(b.studioName).toBe("Studio B");
  });
});
