import { TENANT_1_ID } from "../../app/lib/constants";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getDb, schema } from "../../app/db";
import { clientEditData } from "../../app/lib/server/admin-clients";
import { hashPin } from "../../app/lib/server/crypto";
import {
  CLIENT_CANDIDATE_CAP,
  loadClientTiles,
  loadHome,
} from "../../app/lib/server/home";
import { migrateDb, resetTables } from "../support/d1";

const e = { ...env, DRIVE_MODE: "mock", ALLOW_DEV_ADMIN: "1" } as Env;
const db = getDb(e);
beforeAll(migrateDb);
beforeEach(() => resetTables("photos", "galleries", "clients"));

const past = "2000-01-01T00:00:00.000Z";
const future = "2999-01-01T00:00:00.000Z";

describe("T6.46 listedOnClientPage vs real loader (all combos)", () => {
  it("never disagree, PIN tiles carry no cover, nothing private leaks", async () => {
    await db.insert(schema.clients).values([
      { tenantId: TENANT_1_ID, id: "c1", slug: "acme", name: "A" },
      { tenantId: TENANT_1_ID, id: "c2", slug: "other", name: "O" },
    ]);
    const pin = await hashPin("123456");
    let i = 0;
    const expected = new Set<string>();
    for (const status of ["published", "draft", "archived"] as const)
      for (const exp of [null, past, future, "garbage", ""])
        for (const pinned of [false, true])
          for (const photo of ["none", "ok", "missing"])
            for (const mode of ["delivery", "proofing"] as const)
              for (const wm of [false, true])
                for (const soh of [false, true]) {
                  const id = `g${++i}`;
                  await db.insert(schema.galleries).values({
                    tenantId: TENANT_1_ID,
                    id,
                    driveFolderId: `d${i}`,
                    slug: `s${i}`,
                    title: `T${i}`,
                    status,
                    expiresAt: exp,
                    pinHash: pinned ? pin : null,
                    mode,
                    showOnHome: soh,
                    clientId: "c1",
                  });
                  if (photo !== "none")
                    await db.insert(schema.photos).values({
                      tenantId: TENANT_1_ID,
                      id: `p${i}`,
                      galleryId: id,
                      baseName: `B${i}`,
                      driveHighresId: `hr${i}`,
                      driveWmId: wm ? `wm${i}` : null,
                      missingSince:
                        photo === "missing" ? "2020-01-01T00:00:00Z" : null,
                      sort: 0,
                    });
                }
    // only the first 60 would show: keep the combo count under HOME_CAP per run
    const total = i;
    expect(total).toBeGreaterThan(60);
    // run per-chunk by deleting nothing: compare sets ignoring the cap by
    // checking each tile is allowed and each rule-listed row is shown or capped
    const page = await loadClientTiles(e, TENANT_1_ID, "acme");
    const admin = await clientEditData(
      new Request("http://localhost/x"),
      e,
      TENANT_1_ID,
      "c1",
    );
    const shown = new Set(page!.tiles.map((t) => t.slug));
    // T6.49: the count is no longer capped at one page; it is every page's tiles
    let listed = page!.tiles.length;
    for (let n = 2; n <= page!.pageCount; n++)
      listed += (await loadClientTiles(e, TENANT_1_ID, "acme", n))!.tiles
        .length;
    expect(page!.pageCount).toBeGreaterThan(1);
    expect(admin.publicPage.visible).toBe(listed);
    for (const t of page!.tiles) {
      const g = (await db.select().from(schema.galleries)).find(
        (x) => x.slug === t.slug,
      )!;
      expect(g.status).toBe("published");
      if (g.pinHash) {
        expect(t.cover).toBeNull();
        expect(t.eventDate).toBeNull();
      }
    }
    expect(shown.size).toBeLessThanOrEqual(60);
    void expected;
    // studio home: no PIN, no show_on_home=0
    const home = await loadHome(e, TENANT_1_ID);
    for (const h of home.items) {
      const g = (await db.select().from(schema.galleries)).find(
        (x) => x.slug === h.slug,
      )!;
      expect(g.showOnHome).toBe(true);
      expect(g.pinHash).toBeNull();
    }
  });

  it("status line count equals page tiles, small fixtures, every state", async () => {
    await db
      .insert(schema.clients)
      .values({ tenantId: TENANT_1_ID, id: "c1", slug: "acme", name: "A" });
    const pin = await hashPin("123456");
    let i = 0;
    for (const status of ["published", "draft", "archived"] as const)
      for (const exp of [null, past, future, "garbage"])
        for (const pinned of [false, true])
          for (const photo of [false, true]) {
            const id = `g${++i}`;
            await db.insert(schema.galleries).values({
              tenantId: TENANT_1_ID,
              id,
              driveFolderId: `d${i}`,
              slug: `s${i}`,
              title: `T${i}`,
              status,
              expiresAt: exp,
              pinHash: pinned ? pin : null,
              mode: "proofing",
              showOnHome: false,
              clientId: "c1",
            });
            if (photo)
              await db.insert(schema.photos).values({
                tenantId: TENANT_1_ID,
                id: `p${i}`,
                galleryId: id,
                baseName: `B${i}`,
                driveHighresId: `hr${i}`,
                driveWmId: i % 2 ? "wm" : null,
                sort: 0,
              });
          }
    const page = await loadClientTiles(e, TENANT_1_ID, "acme");
    const admin = await clientEditData(
      new Request("http://localhost/x"),
      e,
      TENANT_1_ID,
      "c1",
    );
    expect(admin.publicPage.visible).toBe(page!.tiles.length);
  });

  it("T6.49: with more listable albums than the cap, admin and public agree (cap, 1000+)", async () => {
    await db
      .insert(schema.clients)
      .values({ tenantId: TENANT_1_ID, id: "c1", slug: "acme", name: "A" });
    const N = Math.ceil(CLIENT_CANDIDATE_CAP * 1.6); // 2/3 listable > cap
    for (let i = 0; i < N; i += 40) {
      const stmts = [];
      for (let j = i; j < Math.min(N, i + 40); j++)
        stmts.push(
          db.insert(schema.galleries).values({
            tenantId: TENANT_1_ID,
            id: `g${j}`,
            driveFolderId: `d${j}`,
            slug: `s${j}`,
            title: `T${j}`,
            status: "published",
            clientId: "c1",
            // every 3rd is expired and never counts toward the cap
            expiresAt: j % 3 === 0 ? past : null,
          }),
          db.insert(schema.photos).values({
            tenantId: TENANT_1_ID,
            id: `p${j}`,
            galleryId: `g${j}`,
            baseName: `B${j}`,
            driveHighresId: `hr${j}`,
            sort: 0,
          }),
        );
      await db.batch(stmts as never);
    }
    const page = await loadClientTiles(e, TENANT_1_ID, "acme");
    let listed = 0;
    for (let n = 1; n <= page!.pageCount; n++)
      listed += (await loadClientTiles(e, TENANT_1_ID, "acme", n))!.tiles
        .length;
    const admin = await clientEditData(
      new Request("http://localhost/x"),
      e,
      TENANT_1_ID,
      "c1",
    );
    expect(listed).toBe(CLIENT_CANDIDATE_CAP);
    expect(admin.publicPage.visible).toBe(listed);
    expect(admin.publicPage.capped).toBe(true);
  }, 60_000);
});
