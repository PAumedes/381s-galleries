import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { TENANT_1_ID as T1 } from "../app/lib/constants";
import { createClient } from "../app/lib/server/clients";
import {
  removeClientLogo,
  saveClientLogo,
  serveClientLogo,
} from "../app/lib/server/client-logo";
import { fillCache } from "../app/lib/server/image-cache";
import { serveImage } from "../app/lib/server/images";
import { resetLogos, saveLogo, serveLogo } from "../app/lib/server/logo";
import {
  emptySweepTotals,
  SWEEP_MIN_AGE_MS,
  sweepPage,
} from "../app/lib/server/orphan-sweep";
import { flushR2 } from "../app/lib/server/sync-state";
import { PNG, JPEG as LOGO_JPEG } from "./logo-fixtures";
import { clearCache } from "./support/cache";
import { migrateDb, resetTables } from "./support/d1";
import { recordR2 } from "./support/r2-recorder";
import {
  fakeWarmDrive,
  photoId,
  seedGallery,
  seedPhotos,
  variantVersions,
  warmGalleryId,
} from "./support/warm";

/**
 * T7.3 characterization (recorded BEFORE the conversion, tenant #1 alone): the
 * R2 calls (operation and key) of /img, a cache fill with a sibling copy, the
 * pending-delete flush, both logo kinds and the orphan sweep. The conversion
 * may only change how the KEYS are derived (and add the legacy lookup).
 */
const norm = (s: string) =>
  s.replace(
    /client-logo-[0-9a-f-]{36}-[0-9a-f]{16}/g,
    "client-logo-<client>-<v>",
  );

beforeAll(migrateDb);
beforeEach(async () => {
  await resetTables("settings", "photos", "galleries", "clients");
  await clearCache();
});

describe("T7.3 R2 calls of tenant #1 (golden)", () => {
  it("img, fill, flush, logos and sweep", async () => {
    const rec = recordR2(env.CACHE);
    const e = { ...env, DRIVE_MODE: "google", CACHE: rec.bucket } as Env;
    const out: string[] = [];
    const section = (name: string) => {
      out.push(`## ${name}`, ...rec.log.map(norm));
      rec.reset();
    };
    const g = warmGalleryId(1);
    await seedGallery(g, { requireEmail: false });
    await seedPhotos(g, 2);
    const p1 = photoId(g, 0);
    const pending: Promise<unknown>[] = [];
    const ctx = {
      waitUntil: (p: Promise<unknown>) => void pending.push(p),
    };
    const drive = fakeWarmDrive().drive;
    const img = (variant: string, headers: HeadersInit = {}) =>
      serveImage(
        new Request(`https://x.test/img/${p1}/${variant}`, { headers }),
        { photoId: p1, variant },
        e,
        ctx,
        { drive, tenantId: T1 },
      );

    expect((await img("thumb")).status).toBe(200);
    await Promise.all(pending);
    section("img miss then store");
    expect((await img("thumb")).status).toBe(200);
    section("img hit");

    const sib = {
      id: "sibling-photo",
      driveWmId: "WM-1",
      variantVersions: variantVersions(),
      proofing: true,
    } as never;
    await fillCache(e, T1, sib, "thumb", drive);
    await fillCache(e, T1, sib, "view-sm", drive);
    await fillCache(e, T1, sib, "view-lg", drive);
    section("fill with sibling copy (proofing)");

    await flushR2(e, T1, () => {}, ["gone1", "gone2/v2"]);
    section("flush pending deletes");

    await saveLogo(e, T1, "on-light", PNG);
    await saveLogo(e, T1, "on-light", LOGO_JPEG);
    await saveLogo(e, T1, "on-dark", PNG);
    await serveLogo(
      new Request("https://x.test/brand/logo/on-light"),
      "on-light",
      e,
      T1,
    );
    await resetLogos(e, T1);
    section("studio logo save, replace, serve, reset");

    const c = await createClient(e, T1, { name: "Acme" });
    await saveClientLogo(e, T1, c.id, PNG);
    await saveClientLogo(e, T1, c.id, LOGO_JPEG);
    const v = (
      await env.DB.prepare("SELECT logo_v FROM clients WHERE id = ?1")
        .bind(c.id)
        .first<{ logo_v: string }>()
    )?.logo_v;
    await serveClientLogo(
      new Request(`https://x.test/brand/client-logo/${c.slug}?v=${v}`),
      e,
      T1,
      c.slug,
    );
    await removeClientLogo(e, T1, c.id);
    section("client logo save, replace, serve, remove");

    // Orphans of the cache: a photo with no row, a v2 key without a version row.
    await clearCache();
    const live = "22222222-2222-4222-8222-222222222222";
    await env.DB.prepare(
      "INSERT INTO photos (tenant_id, id, gallery_id, base_name, drive_highres_id) VALUES (?1, ?2, ?3, 'live', 'hr')",
    )
      .bind(T1, live, g)
      .run();
    for (const k of [
      "11111111-1111-4111-8111-111111111111/thumb",
      `${live}/thumb`,
      `${live}/v2/thumb`,
      // the same, under the tenant prefix (T7.3: what the app writes now)
      `t/${T1}/11111111-1111-4111-8111-111111111111/thumb`,
      `t/${T1}/${live}/thumb`,
      `t/${T1}/${live}/v2/thumb`,
    ])
      await env.CACHE.put(k, new Uint8Array([1, 2, 3]));
    rec.reset();
    const later = new Date(Date.now() + 2 * SWEEP_MIN_AGE_MS);
    const walk = async (mode: "scan" | "delete") => {
      let cursor: string | null = null;
      let totals = emptySweepTotals();
      do {
        const page: Awaited<ReturnType<typeof sweepPage>> = await sweepPage(
          e,
          T1,
          { mode, cursor, totals, now: later },
        );
        cursor = page.cursor;
        totals = page.totals;
      } while (cursor !== null);
      return totals;
    };
    const scan = await walk("scan");
    const del = await walk("delete");
    out.push(JSON.stringify([scan, del]));
    section("sweep scan then delete");

    await expect(out.join("\n") + "\n").toMatchFileSnapshot(
      "./golden/r2-tenant1.txt",
    );
  });
});
