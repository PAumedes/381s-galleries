/* eslint-disable @typescript-eslint/no-explicit-any */
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readGallerySession, updateSession } from "../../app/lib/server/auth";
import {
  backCookie,
  readBackPage,
} from "../../app/lib/server/back-to-client-cookie";
import {
  clientUnlockCookie,
  clientUnlocked,
} from "../../app/lib/server/client-unlock";
import { findGallery, requireVisitor } from "../../app/lib/server/access";
import { createAnonVisitor } from "../../app/lib/server/favorites";
import { loadHome } from "../../app/lib/server/home";
import { clearCache } from "../support/cache";
import { migrateDb, resetTables } from "../support/d1";
import {
  S,
  TABLES,
  browser,
  ensureTenantB,
  seedBoth,
} from "../support/tenant-public";

const e = { ...env, DRIVE_MODE: "mock" } as Env;
const A = S("a");
const BAD: [string, unknown][] = [
  ["undefined", undefined],
  ["null", null],
  ["empty", ""],
  ["blank", "  "],
  ["zero", 0],
  ["object", {}],
];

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

const state = async () =>
  JSON.stringify(
    (await env.DB.prepare("SELECT * FROM rate_limits ORDER BY key").all())
      .results,
  ) +
  JSON.stringify(
    (await env.DB.prepare("SELECT * FROM visitors ORDER BY id").all()).results,
  );

const galleryRow = async () => (await findGallery(e, A.tenant, "boda"))!;

describe("T7.2e adversary: an invalid tenant never mints a tenant-less (= tenant #1) cookie", () => {
  for (const [label, bad] of BAD) {
    it(`updateSession(${label}) does not sign a cookie that tenant #1 would accept`, async () => {
      const g = await galleryRow();
      let cookie: string;
      try {
        cookie = await updateSession(
          browser("/boda"),
          g,
          { unlocked: true },
          e,
          bad as never,
        );
      } catch {
        return; // throwing is the right answer
      }
      // whatever was minted must NOT read back as valid for tenant #1
      const header = cookie.split(";")[0];
      const read = await readGallerySession(
        browser("/boda", { headers: { Cookie: header } }),
        g,
        e,
        A.tenant,
      );
      expect(read).toBeNull();
    });

    it(`clientUnlockCookie(${label}) does not sign a cookie that tenant #1 would accept`, async () => {
      const client = { id: A.clientVault, pinHash: "pbkdf2$1$a$b" };
      let cookie: string;
      try {
        cookie = await clientUnlockCookie(client, e, bad as never, {
          secure: true,
        });
      } catch {
        return;
      }
      const ok = await clientUnlocked(
        browser("/x", { headers: { Cookie: cookie.split(";")[0] } }),
        client,
        e,
        A.tenant,
      );
      expect(ok).toBe(false);
    });

    it(`backCookie(${label}) does not sign a cookie that tenant #1 would accept`, async () => {
      let cookie: string;
      try {
        cookie = await backCookie(A.clientAcme, 2, e, bad as never, {
          secure: true,
        });
      } catch {
        return;
      }
      const page = await readBackPage(
        browser("/x", { headers: { Cookie: cookie.split(";")[0] } }),
        A.clientAcme,
        e,
        A.tenant,
      );
      expect(page).toBeNull();
    });

    it(`createAnonVisitor(${label}) rejects before it writes a rate-limit row`, async () => {
      const g = await galleryRow();
      const before = await state();
      await expect(
        createAnonVisitor(browser("/boda"), e, bad as never, g),
      ).rejects.toThrow();
      expect(await state()).toBe(before);
    });

    it(`loadHome(${label}) / requireVisitor(${label}) reject`, async () => {
      const g = await galleryRow();
      await expect(loadHome(e, bad as never)).rejects.toThrow();
      await expect(
        requireVisitor(e, bad as never, g, { visitorId: A.visitor } as any),
      ).rejects.toThrow();
    });
  }
});
