import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getDb, schema } from "../../app/db";
import { TENANT_1_ID } from "../../app/lib/constants";
import { galleryAction } from "../../app/lib/server/admin-galleries";
import { hashPin } from "../../app/lib/server/crypto";
import { loadGallery } from "../../app/lib/server/gallery";
import { migrateDb, resetTables } from "../support/d1";

// gateAfterRemoval answers "client" before looking at status/expiry, so for a
// draft / expired album the owner is told "visitors are still asked for the
// client PIN", but visitors get the unavailable page, never a PIN prompt.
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
});

describe("removal message for an album visitors cannot reach anyway", () => {
  it.each([
    ["draft", { status: "draft" as const, expiresAt: null }],
    [
      "expired",
      { status: "published" as const, expiresAt: "2000-01-01T00:00:00.000Z" },
    ],
  ])(
    "%s album under a client PIN: message must not promise a PIN prompt",
    async (_n, over) => {
      await db.insert(schema.galleries).values({
        tenantId: TENANT_1_ID,
        id: "g-x",
        driveFolderId: "drive-x",
        slug: "x",
        title: "X",
        clientId: CA,
        pinHash: await hashPin("album-pin-1"),
        ...over,
      });
      const state = (
        await loadGallery(
          new Request("https://gallery.381studios.ar/x"),
          "x",
          e,
          TENANT_1_ID,
        )
      ).data.state;
      expect(state).toBe("unavailable");
      const r = await galleryAction(
        new Request("http://localhost/admin/g/g-x", {
          method: "POST",
          body: new URLSearchParams({ intent: "pin", mode: "remove" }),
        }),
        e,
        TENANT_1_ID,
        "g-x",
      );
      expect(r.message).not.toMatch(/sigue vigente|se les sigue pidiendo/);
    },
  );
});
