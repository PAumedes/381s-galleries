import { env } from "cloudflare:workers";
import { RouterContextProvider } from "react-router";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getDb, schema } from "../app/db";
import { TENANT_1_ID } from "../app/lib/constants";
import { accessFingerprint } from "../app/lib/server/access";
import { pinFingerprint } from "../app/lib/server/auth";
import { tenantContext } from "../app/lib/server/context";
import { signToken, verifyToken } from "../app/lib/server/crypto";
import {
  DL_MAX_IDS,
  handleBulk,
  handleDownloadTokens,
  serveDownload,
} from "../app/lib/server/downloads";
import type { DriveClient } from "../app/lib/server/drive-types";
import { loader as dlLoader } from "../app/routes/dl.$token";
import { clearCache } from "./support/cache";
import { migrateDb, resetTables } from "./support/d1";
import { recordingEnv } from "./support/recording-db";

/**
 * T7.2f: downloads are per tenant. Two tenants with the SAME gallery slug,
 * look-alike photos and the same PIN hash; every path is tried on both sides.
 */
const T1 = TENANT_1_ID;
const T2 = "00000000-0000-4000-8000-000000000002";
const gEnv = { ...env, DRIVE_MODE: "google" } as Env;
const db = getDb(env);
const SIDES = [
  { n: "a", tenant: T1 },
  { n: "b", tenant: T2 },
] as const;
type Side = (typeof SIDES)[number];
const A = SIDES[0];
const B = SIDES[1];
const gal = (s: Side) => `g-${s.n}`;
const pid = (s: Side, i: number) => `p-${s.n}-${i}`;
const JPEG = new Uint8Array([0xff, 0xd8, 1, 2, 0xff, 0xd9]);

function fakeDrive() {
  const calls: string[] = [];
  const drive = {
    async streamFile(id: string) {
      calls.push(id);
      return new Response(JPEG.slice(), {
        headers: { "Content-Length": String(JPEG.length) },
      });
    },
  } as unknown as DriveClient;
  return { drive, calls };
}

beforeAll(async () => {
  await migrateDb();
  // T7.2z drops these; the warm_stamp trigger writes one settings row per tenant.
  await env.DB.prepare("DROP INDEX IF EXISTS settings_key_idx").run();
  await env.DB.prepare("DROP INDEX IF EXISTS rate_limits_key_idx").run();
  await env.DB.prepare(
    "INSERT OR IGNORE INTO tenants (id, subdomain, name, timezone, locale) VALUES (?1, 'dos', 'Dos', 'UTC', 'es')",
  )
    .bind(T2)
    .run();
});
beforeEach(async () => {
  await resetTables(
    "downloads",
    "favorites",
    "visitors",
    "rate_limits",
    "photos",
    "galleries",
  );
  await clearCache();
  for (const s of SIDES) {
    await db.insert(schema.galleries).values({
      id: gal(s),
      tenantId: s.tenant,
      driveFolderId: `f-${s.n}`,
      slug: "boda",
      title: `Boda ${s.n}`,
      status: "published",
      requireEmail: false,
      allowBulk: true,
      pinHash: null,
    });
    await db.insert(schema.photos).values(
      [1, 2].map((i) => ({
        id: pid(s, i),
        tenantId: s.tenant,
        galleryId: gal(s),
        setName: "set",
        baseName: `IMG_${i}`,
        driveHighresId: `hr-${s.n}-${i}`,
        driveWebId: `web-${s.n}-${i}`,
        highresBytes: 1000,
        width: 3000,
        height: 2000,
        sort: i,
      })),
    );
  }
});

const post = (path: string, body: unknown, cookie?: string) =>
  new Request(`https://x.test/api/g/boda/${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "CF-Connecting-IP": "9.9.9.9",
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: JSON.stringify(body),
  });
const claimsOf = (url: string) =>
  verifyToken<Record<string, unknown>>(
    url.replace("/dl/", ""),
    env.DOWNLOAD_SECRET,
  );
async function mint(s: Side, photoIds: string[], variant = "highres") {
  const res = await handleDownloadTokens(
    post("download-tokens", { photoIds, variant }),
    "boda",
    gEnv,
    s.tenant,
  );
  return (await res.json()) as {
    tokens: { photoId: string; url: string }[];
    missing: string[];
  };
}
const sessionCookieOf = async (s: Side) => {
  const res = await handleDownloadTokens(
    post("download-tokens", { photoIds: [pid(s, 1)], variant: "highres" }),
    "boda",
    gEnv,
    s.tenant,
  );
  return (res.headers.get("Set-Cookie") ?? "").split(";")[0];
};
const serve = (tenantId: string, token: string, drive: DriveClient) =>
  serveDownload(
    new Request("https://x.test/dl/t", {
      headers: { "CF-Connecting-IP": "9.9.9.9" },
    }),
    token,
    gEnv,
    { drive, tenantId },
  );
async function claimed(
  s: Side,
  over: Record<string, unknown> = {},
  drop: string[] = [],
) {
  const c: Record<string, unknown> = {
    t: "dl",
    jti: `j-${Math.random()}`,
    g: gal(s),
    p: pid(s, 1),
    v: "highres",
    vid: "x",
    pf: await accessFingerprint(env, s.tenant, {
      pinHash: null,
      clientPinHash: null,
      clientPinEpoch: null,
    } as never),
    tn: s.tenant,
    ...over,
  };
  for (const k of drop) delete c[k];
  return signToken(c, env.DOWNLOAD_SECRET, 600);
}

describe("T7.2f the dl token names its tenant", () => {
  it("single and bulk-tagged tokens carry tn = the request's tenant", async () => {
    for (const s of SIDES) {
      const r = await mint(s, [pid(s, 1)]);
      expect((await claimsOf(r.tokens[0].url))?.tn).toBe(s.tenant);
      const m = await mint(s, [pid(s, 1), pid(s, 2)]);
      for (const t of m.tokens)
        expect((await claimsOf(t.url))?.tn).toBe(s.tenant);
    }
  });

  it("a minter refuses a blank tenant before signing anything", async () => {
    for (const bad of ["", "  "]) {
      await expect(
        handleDownloadTokens(
          post("download-tokens", { photoIds: [pid(A, 1)], variant: "web" }),
          "boda",
          gEnv,
          bad,
        ),
      ).rejects.toThrow();
      await expect(
        handleBulk(
          post("bulk", { scope: "all", variant: "web" }),
          "boda",
          gEnv,
          bad,
        ),
      ).rejects.toThrow();
    }
  });

  it("a token minted on A downloads on A only, on B it is gone without a Drive call", async () => {
    const { tokens } = await mint(A, [pid(A, 1)]);
    const token = tokens[0].url.replace("/dl/", "");
    const { drive, calls } = fakeDrive();
    expect((await serve(T2, token, drive)).status).toBe(410);
    expect(calls).toEqual([]);
    expect((await serve(T1, token, drive)).status).toBe(200);
    expect(calls).toEqual(["hr-a-1"]);
  });

  it("a token minted on B downloads on B, never on A (B's own ids, same slug)", async () => {
    const { tokens } = await mint(B, [pid(B, 2)]);
    const token = tokens[0].url.replace("/dl/", "");
    const { drive, calls } = fakeDrive();
    expect((await serve(T1, token, drive)).status).toBe(410);
    expect((await serve(T2, token, drive)).status).toBe(200);
    expect(calls).toEqual(["hr-b-2"]);
  });

  it("a token minted before the deploy (no tn) still works for tenant #1 only", async () => {
    const old = await claimed(A, {}, ["tn"]);
    const { drive, calls } = fakeDrive();
    expect((await serve(T1, old, drive)).status).toBe(200);
    expect(calls).toEqual(["hr-a-1"]);
    const oldB = await claimed(B, {}, ["tn"]);
    expect((await serve(T2, oldB, drive)).status).toBe(410);
    expect(calls).toEqual(["hr-a-1"]);
  });

  it("a tn of another type or of the wrong tenant is gone", async () => {
    const { drive, calls } = fakeDrive();
    for (const tn of [T2, 1, null, "", ["x"], {}]) {
      const tok = await claimed(A, { tn });
      expect((await serve(T1, tok, drive)).status).toBe(410);
    }
    expect(calls).toEqual([]);
  });

  it("the route passes the Host's tenant (B's token on A's Host is gone)", async () => {
    const { tokens } = await mint(B, [pid(B, 1)]);
    const token = tokens[0].url.replace("/dl/", "");
    const args = (t: string) => {
      const c = new RouterContextProvider();
      c.set(tenantContext, { id: t } as never);
      return {
        request: new Request("https://x.test/dl/t", {
          headers: { "CF-Connecting-IP": "9.9.9.9" },
        }),
        params: { token },
        context: c,
      } as never;
    };
    expect((await dlLoader(args(T1))).status).toBe(410);
  });

  it("every download row of a served token names the serving tenant", async () => {
    const { drive } = fakeDrive();
    for (const s of SIDES) {
      const { tokens } = await mint(s, [pid(s, 1)]);
      expect(
        (await serve(s.tenant, tokens[0].url.replace("/dl/", ""), drive))
          .status,
      ).toBe(200);
    }
    const rows = (
      await env.DB.prepare(
        "SELECT tenant_id, gallery_id FROM downloads ORDER BY gallery_id",
      ).all()
    ).results;
    expect(rows).toEqual([
      { tenant_id: T1, gallery_id: gal(A) },
      { tenant_id: T2, gallery_id: gal(B) },
    ]);
  });
});

describe("T7.2f the access fingerprint takes the tenant into account", () => {
  const row = (pinHash: string | null) =>
    ({ pinHash, clientPinHash: null, clientPinEpoch: null }) as never;
  const rowC = () =>
    ({ pinHash: "h", clientPinHash: "c", clientPinEpoch: 2 }) as never;

  it("is unchanged for tenant #1 (links minted before the deploy keep working)", async () => {
    expect(await accessFingerprint(env, T1, row(null))).toBe(
      await pinFingerprint(null, env),
    );
    expect(await accessFingerprint(env, T1, row("h"))).toBe(
      await pinFingerprint("h", env),
    );
    expect(await accessFingerprint(env, T1, rowC())).toBe(
      await pinFingerprint("h|client|c|2", env),
    );
  });

  it("differs per tenant for the same PIN state, and per PIN state inside a tenant", async () => {
    for (const r of [row(null), row("h"), rowC()]) {
      expect(await accessFingerprint(env, T2, r)).not.toBe(
        await accessFingerprint(env, T1, r),
      );
    }
    expect(await accessFingerprint(env, T2, row("h"))).not.toBe(
      await accessFingerprint(env, T2, row("i")),
    );
    expect(await accessFingerprint(env, T2, row(null))).not.toBe(
      await accessFingerprint(env, T2, row("")),
    );
  });

  it("a token whose pf was computed for the other tenant is gone", async () => {
    const t1pf = await accessFingerprint(env, T1, row(null));
    const tok = await claimed(B, { pf: t1pf });
    const { drive, calls } = fakeDrive();
    expect((await serve(T2, tok, drive)).status).toBe(410);
    expect(calls).toEqual([]);
    const ok = await claimed(B);
    expect((await serve(T2, ok, drive)).status).toBe(200);
  });
});

describe("T7.2f bulk and token requests read the tenant's own rows", () => {
  it("bulk 'all' lists only the tenant's photos and logs a row for it", async () => {
    for (const s of SIDES) {
      const res = await handleBulk(
        post("bulk", { scope: "all", variant: "web" }),
        "boda",
        gEnv,
        s.tenant,
      );
      const body = (await res.json()) as { photoIds: string[] };
      expect(body.photoIds).toEqual([pid(s, 1), pid(s, 2)]);
    }
    const rows = (
      await env.DB.prepare(
        "SELECT tenant_id, gallery_id, kind FROM downloads ORDER BY gallery_id",
      ).all()
    ).results;
    expect(rows).toEqual([
      { tenant_id: T1, gallery_id: gal(A), kind: "bulk" },
      { tenant_id: T2, gallery_id: gal(B), kind: "bulk" },
    ]);
  });

  it("a photo id of the other tenant is 'missing', never a token", async () => {
    const r = await mint(A, [pid(B, 1), pid(A, 1)]);
    expect(r.missing).toEqual([pid(B, 1)]);
    expect(r.tokens.map((t) => t.photoId)).toEqual([pid(A, 1)]);
  });

  it("a bulk id is the caller's own tenant's: a row of the other tenant is refused", async () => {
    const cookie = await sessionCookieOf(A);
    const visitor = (
      await env.DB.prepare("SELECT id FROM visitors WHERE tenant_id = ?1")
        .bind(T1)
        .all()
    ).results[0] as { id: string };
    // Seed a bulk row on BOTH sides with the same gallery and visitor ids:
    // downloads has no FK to galleries, only the tenant column tells them apart.
    const row = (id: string, tenantId: string) => ({
      id,
      tenantId,
      galleryId: gal(A),
      photoId: null,
      visitorId: visitor.id,
      variant: "web" as const,
      kind: "bulk" as const,
    });
    await db
      .insert(schema.downloads)
      .values([row("bulk-own", T1), row("bulk-foreign", T2)]);
    const ask = async (bulkId: string) =>
      handleDownloadTokens(
        post(
          "download-tokens",
          { photoIds: [pid(A, 1)], variant: "web", bulkId },
          cookie,
        ),
        "boda",
        gEnv,
        T1,
      );
    expect((await ask("bulk-own")).status).toBe(200);
    expect((await ask("bulk-foreign")).status).toBe(400);
  });

  it("the biggest token request stays within 100 bound parameters per statement", async () => {
    const ids = Array.from({ length: DL_MAX_IDS }, (_, i) => `x-${i}`);
    const { e, seen } = recordingEnv(gEnv);
    const res = await handleDownloadTokens(
      post("download-tokens", { photoIds: ids, variant: "web" }),
      "boda",
      e,
      T1,
    );
    expect(res.status).toBe(200);
    expect(Math.max(...seen.map((s) => s.binds.length))).toBeLessThanOrEqual(
      100,
    );
  });
});

describe("T7.2f statements: tenant predicate everywhere, no table scan", () => {
  it("every statement of tokens, bulk and /dl names the tenant and uses an index", async () => {
    const { e, seen } = recordingEnv(gEnv);
    const { drive } = fakeDrive();
    const r = await handleDownloadTokens(
      post("download-tokens", { photoIds: [pid(A, 1)], variant: "highres" }),
      "boda",
      e,
      T1,
    );
    const url = ((await r.json()) as { tokens: { url: string }[] }).tokens[0]
      .url;
    await handleBulk(
      post("bulk", { scope: "all", variant: "web" }),
      "boda",
      e,
      T1,
    );
    await serveDownload(
      new Request("https://x.test" + url, {
        headers: { "CF-Connecting-IP": "9.9.9.9" },
      }),
      url.replace("/dl/", ""),
      e,
      { drive, tenantId: T1 },
    );
    const mine = seen.filter((s) =>
      /"(photos|downloads|visitors|galleries)"/.test(s.sql),
    );
    expect(mine.length).toBeGreaterThan(5);
    for (const s of mine) {
      expect(s.sql, s.sql).toMatch(/tenant_id/);
      expect(s.binds, s.sql).toContain(T1);
      const plan = (
        await env.DB.prepare(`EXPLAIN QUERY PLAN ${s.sql}`)
          .bind(...s.binds)
          .all()
      ).results as { detail: string }[];
      for (const p of plan) expect(p.detail, s.sql).not.toMatch(/^SCAN /);
    }
  });
});
