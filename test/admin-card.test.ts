import { TENANT_1_ID } from "../app/lib/server/tenant";
import { migrateDb } from "./support/d1";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getDb, schema } from "../app/db";
import { cardData, headers } from "../app/routes/admin.g.$id.card";
import { editData } from "../app/routes/admin.g.$id";

const e = { ...env, DRIVE_MODE: "mock", ALLOW_DEV_ADMIN: "1" } as Env;
const nonAdmin = { ...e, ALLOW_DEV_ADMIN: "0" } as Env;
const db = getDb(env);
const ID = "00000000-0000-4000-8000-0000000000c1";

beforeAll(async () => {
  await migrateDb();
});
beforeEach(async () => {
  await db.delete(schema.galleries);
  await db.insert(schema.galleries).values({
    tenantId: TENANT_1_ID,
    id: ID,
    driveFolderId: "drive-folder-secret",
    slug: "boda-ana",
    title: "Boda Ana",
    status: "draft",
    eventDate: "2026-11-01",
    pinHash: "pbkdf2$100000$aaa$bbb",
  });
});

const req = (q = "") =>
  new Request(`http://localhost:5173/admin/g/${ID}/card${q}`);
const status = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (x) {
    return (x as Response).status;
  }
  return 200;
};

describe("card route loader", () => {
  it("401 for non-admin, 404 unknown", async () => {
    expect(await status(cardData(req(), nonAdmin, ID, TENANT_1_ID))).toBe(401);
    expect(await status(cardData(req(), e, "nope", TENANT_1_ID))).toBe(404);
  });
  it("T7.2z: a gallery of another tenant is the same 404 as a missing id (the loader filters tenant_id)", async () => {
    const T2 = "00000000-0000-4000-8000-0000000000b2";
    await env.DB.prepare(
      "INSERT OR IGNORE INTO tenants (id, subdomain, name, timezone, locale) VALUES (?1, 'card-dos', 'Dos', 'UTC', 'es')",
    )
      .bind(T2)
      .run();
    await db.insert(schema.galleries).values({
      tenantId: T2,
      id: "00000000-0000-4000-8000-0000000000c2",
      driveFolderId: "drive-folder-other",
      slug: "otra",
      title: "Otra",
      status: "draft",
    });
    expect(
      await status(
        cardData(req(), e, "00000000-0000-4000-8000-0000000000c2", TENANT_1_ID),
      ),
    ).toBe(404);
    expect(await status(cardData(req(), e, ID, T2))).toBe(404);
    expect(await status(cardData(req(), e, ID, TENANT_1_ID))).toBe(200);
  });
  it("returns public url from canonical origin, no pin hash, no drive id", async () => {
    const d = await cardData(req(), e, ID, TENANT_1_ID);
    expect(d.url).toBe("https://gallery.381studios.ar/boda-ana");
    expect(d.title).toBe("Boda Ana");
    expect(d.hasPin).toBe(true);
    expect(d.lang).toBe("es");
    const s = JSON.stringify(d);
    expect(s).not.toContain("pbkdf2");
    expect(s).not.toContain("secret");
  });
  it("?lang=en switches, unknown falls back to es", async () => {
    expect((await cardData(req("?lang=en"), e, ID, TENANT_1_ID)).lang).toBe(
      "en",
    );
    expect((await cardData(req("?lang=xx"), e, ID, TENANT_1_ID)).lang).toBe(
      "es",
    );
  });
  it("is noindex and no-store", () => {
    const h = headers() as Record<string, string>;
    expect(h["X-Robots-Tag"]).toMatch(/noindex/);
    expect(h["Cache-Control"]).toMatch(/no-store/);
  });
  it("edit loader exposes the canonical origin for the share URL", async () => {
    const d = await editData(req(), e, ID, TENANT_1_ID);
    expect(d.origin).toBe("https://gallery.381studios.ar");
  });
});
