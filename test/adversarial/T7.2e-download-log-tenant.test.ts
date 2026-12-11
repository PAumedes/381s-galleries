import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { accessFingerprint } from "../../app/lib/server/access";
import { signToken } from "../../app/lib/server/crypto";
import { serveDownload } from "../../app/lib/server/download-serve";
import type { DriveClient } from "../../app/lib/server/drive-types";
import { clearCache } from "../support/cache";
import { migrateDb, resetTables } from "../support/d1";
import {
  S,
  T1,
  T2,
  TABLES,
  ensureTenantB,
  seedBoth,
} from "../support/tenant-public";

const e = { ...env, DRIVE_MODE: "mock" } as Env;
const B = S("b");

beforeAll(async () => {
  await migrateDb();
  await env.DB.prepare("DROP INDEX IF EXISTS settings_key_idx").run();
  await env.DB.prepare("DROP INDEX IF EXISTS rate_limits_key_idx").run();
  await ensureTenantB();
});
beforeEach(async () => {
  await resetTables(...TABLES);
  await clearCache();
  await seedBoth();
});

describe("T7.2e adversary: /dl logs the download under the request's tenant", () => {
  it("a download served on B's host for B's photo is a tenant B row, not tenant #1", async () => {
    const token = await signToken(
      {
        t: "dl",
        jti: "j-adv-b",
        g: B.boda,
        p: B.bodaP1,
        v: "web",
        vid: B.visitor,
        pf: await accessFingerprint(env, T2, { pinHash: null } as never),
        tn: T2,
      },
      env.DOWNLOAD_SECRET,
      600,
    );
    const res = await serveDownload(
      new Request("https://b.test/dl/x", {
        headers: { "CF-Connecting-IP": "198.51.100.9" },
      }),
      token,
      e,
      { drive: {} as DriveClient, tenantId: T2 },
    );
    expect(res.status).toBe(302);
    const row = await env.DB.prepare(
      "SELECT tenant_id FROM downloads WHERE token_id = 'j-adv-b'",
    ).first<{ tenant_id: string }>();
    expect(row).not.toBeNull();
    // fails today: the insert names no tenant_id, the column DEFAULT is tenant #1
    expect(row!.tenant_id).toBe(T2);
    const leaked = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM downloads WHERE tenant_id = ?1 AND gallery_id = ?2",
    )
      .bind(T1, B.boda)
      .first<{ n: number }>();
    expect(leaked!.n).toBe(0);
  });
});
