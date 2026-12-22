import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { getDb, schema } from "../../app/db";
import { TENANT_1_ID } from "../../app/lib/constants";
import { galleryAction } from "../../app/lib/server/admin-galleries";
import { clientAction } from "../../app/lib/server/admin-clients";
import { hashPin } from "../../app/lib/server/crypto";
import { createMockDrive } from "../../app/lib/server/drive-mock";
import { FOLDER_MIME } from "../../app/lib/server/drive-types";
import { loadGallery } from "../../app/lib/server/gallery";
import { runSync } from "../../app/lib/server/sync";
import { migrateDb, resetTables } from "../support/d1";

// Attacks that HELD (these pass): removal survives later syncs, is tenant-scoped,
// and the client-PIN removal path opens the album.
const e = { ...env, DRIVE_MODE: "mock", ALLOW_DEV_ADMIN: "1" } as Env;
const db = getDb(env);
const T2 = "00000000-0000-4000-8000-0000000000b9";
const post = (url: string, fields: Record<string, string>) =>
  new Request(url, { method: "POST", body: new URLSearchParams(fields) });
const state = (host: string, slug: string, tenant: string) =>
  loadGallery(new Request(`https://${host}/${slug}`), slug, e, tenant).then(
    (r) => r.data.state,
  );

beforeAll(migrateDb);
beforeEach(async () => {
  await resetTables("photos", "galleries", "clients", "settings");
  await env.DB.prepare(
    "INSERT OR IGNORE INTO tenants (id, subdomain, name, timezone, locale) VALUES (?1, 'pato', 'Pato', 'UTC', 'es')",
  )
    .bind(T2)
    .run();
});

describe("held", () => {
  it("synced album: removal is not undone by later forced syncs", async () => {
    await db.insert(schema.settings).values({
      tenantId: TENANT_1_ID,
      key: "drive_root_id",
      value: "root",
    });
    const mk = (m: string) =>
      createMockDrive({
        rootId: "root",
        entries: [
          {
            id: "root",
            name: "root",
            mimeType: FOLDER_MIME,
            modifiedTime: m,
            parentId: null,
          },
          {
            id: "alpha",
            name: "Alpha",
            mimeType: FOLDER_MIME,
            modifiedTime: m,
            parentId: "root",
          },
          {
            id: "hr",
            name: "high-res",
            mimeType: FOLDER_MIME,
            modifiedTime: m,
            parentId: "alpha",
          },
          {
            id: "p1",
            name: "A.jpg",
            mimeType: "image/jpeg",
            modifiedTime: m,
            parentId: "hr",
            width: 10,
            height: 10,
          },
        ],
      });
    await runSync(e, TENANT_1_ID, {
      drive: mk("2026-01-01T00:00:00.000Z"),
      force: true,
      now: new Date("2026-03-01T00:00:00Z"),
    });
    const [g] = await db.select().from(schema.galleries);
    await galleryAction(
      post("http://localhost/x", { intent: "status", to: "published" }),
      e,
      TENANT_1_ID,
      g!.id,
    );
    await galleryAction(
      post("http://localhost/x", {
        intent: "pin",
        mode: "set",
        pin: "secret-123",
      }),
      e,
      TENANT_1_ID,
      g!.id,
    );
    await galleryAction(
      post("http://localhost/x", { intent: "pin", mode: "remove" }),
      e,
      TENANT_1_ID,
      g!.id,
    );
    for (const [i, m] of [
      "2026-02-01T00:00:00.000Z",
      "2026-02-02T00:00:00.000Z",
    ].entries())
      await runSync(e, TENANT_1_ID, {
        drive: mk(m),
        force: true,
        now: new Date(Date.parse("2026-03-01T00:01:00Z") + i * 60000),
      });
    const [after] = await db.select().from(schema.galleries);
    expect(after!.pinHash).toBeNull();
    expect(await state("gallery.381studios.ar", after!.slug, TENANT_1_ID)).toBe(
      "open",
    );
  });

  it("tenant 2: removal opens only that tenant's album; same slug in tenant 1 keeps its PIN", async () => {
    for (const [t, id] of [
      [TENANT_1_ID, "g1"],
      [T2, "g2"],
    ] as const)
      await db.insert(schema.galleries).values({
        tenantId: t,
        id,
        driveFolderId: `d-${id}`,
        slug: "boda",
        title: "B",
        status: "published",
        pinHash: await hashPin("secret-123"),
      });
    await galleryAction(
      post("http://localhost/x", { intent: "pin", mode: "remove" }),
      e,
      T2,
      "g2",
    );
    expect(await state("pato.shots.ar", "boda", T2)).toBe("open");
    expect(await state("gallery.381studios.ar", "boda", TENANT_1_ID)).toBe(
      "locked",
    );
    // an id of another tenant is a 404, not a silent no-op that reports success
    await expect(
      galleryAction(
        post("http://localhost/x", { intent: "pin", mode: "remove" }),
        e,
        T2,
        "g1",
      ),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("client PIN removal opens the album; stale cookie irrelevant", async () => {
    await db.insert(schema.clients).values({
      tenantId: TENANT_1_ID,
      id: "c1",
      slug: "acme",
      name: "Acme",
      pinHash: await hashPin("client-pin-1"),
    });
    await db.insert(schema.galleries).values({
      tenantId: TENANT_1_ID,
      id: "g1",
      driveFolderId: "d1",
      slug: "boda",
      title: "B",
      status: "published",
      clientId: "c1",
    });
    expect(await state("gallery.381studios.ar", "boda", TENANT_1_ID)).toBe(
      "locked",
    );
    await clientAction(
      post("http://localhost/x", { intent: "pinRemove" }),
      e,
      TENANT_1_ID,
      "c1",
    );
    expect(await state("gallery.381studios.ar", "boda", TENANT_1_ID)).toBe(
      "open",
    );
    const [c] = await db
      .select()
      .from(schema.clients)
      .where(eq(schema.clients.id, "c1"));
    expect(c!.pinHash).toBeNull();
  });
});
