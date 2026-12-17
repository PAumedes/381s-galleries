import { env } from "cloudflare:workers";
import { RouterContextProvider } from "react-router";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getDb, schema } from "../app/db";
import { TENANT_1_ID } from "../app/lib/constants";
import { nonceContext, tenantContext } from "../app/lib/server/context";
import { handleGenericManifest } from "../app/lib/server/manifest";
import { cardData } from "../app/routes/admin.g.$id.card";
import { loader as rootLoader } from "../app/root";
import { setupData } from "../app/routes/admin.setup";
import { migrateDb, resetTables } from "./support/d1";

/**
 * T7.7 characterization (recorded on the code BEFORE the brand conversion):
 * what tenant #1 shows for its name, timezone and origin. The conversion must
 * not change one byte of it while tenant #1's settings are unchanged.
 */
const e = { ...env, DRIVE_MODE: "mock", ALLOW_DEV_ADMIN: "1" } as Env;
const ID = "00000000-0000-4000-8000-0000000000c1";

beforeAll(migrateDb);
beforeEach(async () => {
  await resetTables("galleries", "settings");
  await getDb(env)
    .insert(schema.galleries)
    .values({
      tenantId: TENANT_1_ID,
      id: ID,
      driveFolderId: "f1",
      slug: "boda",
      title: "Boda",
      status: "published",
      eventDate: "2026-11-01",
    });
});

function ctx() {
  const c = new RouterContextProvider();
  c.set(tenantContext, { id: TENANT_1_ID } as never);
  c.set(nonceContext, "n");
  return c;
}

async function plain(x: unknown) {
  if (x instanceof Response)
    return { status: x.status, body: await x.text() };
  return JSON.parse(JSON.stringify(x));
}

describe("T7.7 brand of tenant #1 (golden)", () => {
  it("root, card, manifest and setup show the same bytes", async () => {
    const req = new Request("https://gallery.381studios.ar/boda");
    const root = await rootLoader({
      request: req,
      context: ctx(),
      params: {},
    } as never);
    const card = await cardData(
      new Request(`http://localhost/admin/g/${ID}/card`),
      e,
      ID,
      TENANT_1_ID,
    );
    const manifest = await handleGenericManifest(req, e, TENANT_1_ID);
    const setup = await setupData(
      new Request("http://localhost/admin/setup"),
      e,
      TENANT_1_ID,
    );
    const out = {
      root: await plain(root),
      card,
      manifest: await plain(manifest),
      setupStudio: setup.studioName,
    };
    await expect(JSON.stringify(out, null, 2)).toMatchFileSnapshot(
      "./golden/brand-tenant1.txt",
    );
    expect(out.root).toBeTruthy();
  });
});
