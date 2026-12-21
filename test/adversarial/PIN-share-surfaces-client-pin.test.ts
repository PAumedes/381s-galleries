import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getDb, schema } from "../../app/db";
import { TENANT_1_ID } from "../../app/lib/constants";
import { hashPin } from "../../app/lib/server/crypto";
import { cardData } from "../../app/routes/admin.g.$id.card";
import { previewData } from "../../app/routes/admin.g.$id.preview";
import { migrateDb, resetTables } from "../support/d1";

// The album is gated by its CLIENT's PIN, with no PIN of its own. Every admin
// surface that tells the owner "this album has a PIN" (printed card, preview,
// share panel) reads only galleries.pin_hash, so the owner shares/prints a
// link that does not mention the PIN while visitors are asked for one.
const e = { ...env, DRIVE_MODE: "mock", ALLOW_DEV_ADMIN: "1" } as Env;
const db = getDb(env);
const CA = "cccccccc-0000-0000-0000-00000000000a";

beforeAll(migrateDb);
beforeEach(async () => {
  await resetTables("photos", "galleries", "clients");
  await db.insert(schema.clients).values({
    tenantId: TENANT_1_ID,
    id: CA,
    slug: "acme",
    name: "Acme",
    pinHash: await hashPin("client-pin-1"),
  });
  await db.insert(schema.galleries).values({
    tenantId: TENANT_1_ID,
    id: "g-boda",
    driveFolderId: "drive-boda",
    slug: "boda",
    title: "Boda",
    status: "published",
    clientId: CA,
  });
});

describe("admin surfaces ignore the client PIN", () => {
  it("the printable card prints the 'PIN: ____' line when the client PIN gates the album", async () => {
    const d = await cardData(
      new Request("http://localhost:5173/admin/g/g-boda/card"),
      e,
      "g-boda",
      TENANT_1_ID,
    );
    expect(d.hasPin).toBe(true);
  });

  it("the admin preview says the album is behind a PIN", async () => {
    const d = await previewData(
      new Request("http://localhost:5173/admin/g/g-boda/preview"),
      e,
      "g-boda",
      TENANT_1_ID,
    );
    expect(d.hasPin).toBe(true);
  });
});
