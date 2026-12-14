import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getDb, schema } from "../../app/db";
import { TENANT_1_ID as T1 } from "../../app/lib/constants";
import {
  copyLegacyPage,
  deleteLegacyPage,
  emptyLegacyTotals,
} from "../../app/lib/server/r2-legacy";
import { serveLogo } from "../../app/lib/server/logo";
import { putTenantSetting, SETTINGS_KEYS } from "../../app/lib/server/settings";
import { clearCache } from "../support/cache";
import { migrateDb, resetTables } from "../support/d1";

const G = "aaaaaaaa-0000-4000-8000-00000000000a";
const pid = (n: number) =>
  `aaaaaaaa-2222-4222-8222-${n.toString(16).padStart(12, "0")}`;
const NEW = `t/${T1}/`;
const db = getDb(env);

async function walkAll(
  step: typeof deleteLegacyPage | typeof copyLegacyPage,
  e: Env,
) {
  let cursor: string | null = null;
  let totals = emptyLegacyTotals();
  do {
    const p = await step(e, T1, { cursor, totals });
    cursor = p.cursor;
    totals = p.totals;
  } while (cursor !== null);
  return totals;
}

beforeAll(migrateDb);
beforeEach(async () => {
  await resetTables("settings", "photo_versions", "photos", "galleries");
  await clearCache();
  await db.insert(schema.galleries).values({
    id: G,
    tenantId: T1,
    driveFolderId: "f",
    slug: "g",
    title: "G",
    status: "published",
  });
});

describe("T7.3 adversarial: delete-legacy verification", () => {
  it("does not delete a legacy object whose 'copy' has the same size but different content", async () => {
    await env.CACHE.put(`${pid(1)}/thumb`, "AAAAAAAAAA", {
      customMetadata: { v: "1" },
    });
    await env.CACHE.put(`${NEW}${pid(1)}/thumb`, "BBBBBBBBBB", {
      customMetadata: { v: "1" },
    });
    const a = (await env.CACHE.head(`${pid(1)}/thumb`))!;
    const b = (await env.CACHE.head(`${NEW}${pid(1)}/thumb`))!;
    expect(a.etag).not.toBe(b.etag); // etag (md5 of a single put) tells them apart
    await walkAll(deleteLegacyPage, env as Env);
    expect(await env.CACHE.head(`${pid(1)}/thumb`)).not.toBeNull();
  });

  it("a studio logo (R2 is its ONLY copy) is not deleted when the same-size new key lacks the v metadata, which makes serveLogo 404", async () => {
    const v = "0123456789abcdef";
    const body = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
    await putTenantSetting(
      env,
      T1,
      SETTINGS_KEYS.logoOnLight,
      JSON.stringify({ t: "image/png", v }),
    );
    await env.CACHE.put(`brand/logo-on-light-${v}`, body, {
      httpMetadata: { contentType: "image/png" },
      customMetadata: { v },
    });
    await env.CACHE.put(`${NEW}brand/logo-on-light-${v}`, body, {
      httpMetadata: { contentType: "image/png" },
    });
    const serve = () =>
      serveLogo(
        new Request("https://x/brand/logo"),
        "on-light",
        env as Env,
        T1,
      );
    // precondition: before the delete step the legacy object is served
    expect((await serve()).status).toBe(200);
    await walkAll(deleteLegacyPage, env as Env);
    const res = await serveLogo(
      new Request("https://x/brand/logo"),
      "on-light",
      env as Env,
      T1,
    );
    expect(res.status).toBe(200);
  });
});

describe("T7.3 adversarial: copy race", () => {
  it("never overwrites a new key that appears between the head and the put", async () => {
    await db.insert(schema.photos).values({
      id: pid(2),
      tenantId: T1,
      galleryId: G,
      baseName: "b",
      driveHighresId: "h",
    });
    await env.CACHE.put(`${pid(2)}/thumb`, "STALE-LEGACY", {
      customMetadata: { v: "old" },
    });
    const dest = `${NEW}${pid(2)}/thumb`;
    const bucket = new Proxy(env.CACHE, {
      get(t, p) {
        const val = (t as never)[p] as unknown;
        if (typeof val !== "function") return val;
        const fn = val as (...a: unknown[]) => Promise<unknown>;
        if (p !== "get") return fn.bind(t);
        return async (...a: unknown[]) => {
          const r = await fn.apply(t, a);
          // a warm / fill writes the fresh object while the copy holds the old body
          await t.put(dest, "FRESH-FROM-DRIVE", {
            customMetadata: { v: "new" },
          });
          return r;
        };
      },
    });
    await walkAll(copyLegacyPage, { ...env, CACHE: bucket } as Env);
    expect(await (await env.CACHE.get(dest))!.text()).toBe("FRESH-FROM-DRIVE");
  });
});
