import { TENANT_1_ID } from "../../app/lib/constants";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  CLIENT_LOGO_R2_PREFIX,
  saveClientLogo,
  serveClientLogo,
} from "../../app/lib/server/client-logo";
import { clientLogoPath } from "../../app/lib/client-logo-url";
import { createClient, deleteClient } from "../../app/lib/server/clients";
import { clearCache } from "../support/cache";
import { migrateDb, resetTables } from "../support/d1";
import { PNG, JPEG } from "../logo-fixtures";

const e = { ...env, DRIVE_MODE: "mock", ALLOW_DEV_ADMIN: "1" } as Env;

beforeAll(migrateDb);
beforeEach(async () => {
  await resetTables("galleries", "clients");
  await clearCache();
});

const keys = async () =>
  (
    await env.CACHE.list({
      prefix: `t/${TENANT_1_ID}/${CLIENT_LOGO_R2_PREFIX}`,
    })
  ).objects.map((o) => o.key);

describe("T6.61 adversarial", () => {
  it("a transient R2 delete failure must not make a client undeletable", async () => {
    const c = await createClient(e, TENANT_1_ID, { name: "Acme" });
    await saveClientLogo(e, TENANT_1_ID, c.id, PNG);
    const failing = {
      ...e,
      CACHE: new Proxy(env.CACHE, {
        get(t, p) {
          if (p === "delete")
            return async () => {
              throw new Error("R2 500");
            };
          const v = Reflect.get(t, p);
          return typeof v === "function" ? v.bind(t) : v;
        },
      }),
    } as Env;
    await expect(
      deleteClient(failing, TENANT_1_ID, c.id),
    ).resolves.toBeUndefined();
    const row = await env.DB.prepare("SELECT id FROM clients WHERE id = ?1")
      .bind(c.id)
      .first();
    expect(row).toBeNull();
  });

  it("concurrent first uploads leave exactly one object (no orphan)", async () => {
    const c = await createClient(e, TENANT_1_ID, { name: "Acme" });
    await Promise.all([
      saveClientLogo(e, TENANT_1_ID, c.id, PNG),
      saveClientLogo(e, TENANT_1_ID, c.id, JPEG),
    ]);
    expect((await keys()).length).toBe(1);
  });

  it("a logo URL learned while the client had no PIN stops working once a PIN is set", async () => {
    const c = await createClient(e, TENANT_1_ID, { name: "Acme" });
    await saveClientLogo(e, TENANT_1_ID, c.id, PNG);
    const v = (await env.DB.prepare("SELECT logo_v FROM clients WHERE id=?1")
      .bind(c.id)
      .first<{ logo_v: string }>())!.logo_v;
    await env.DB.prepare("UPDATE clients SET pin_hash = 'x' WHERE id = ?1")
      .bind(c.id)
      .run();
    const res = await serveClientLogo(
      new Request(`http://localhost${clientLogoPath(c.slug, v)}`),
      e,
      TENANT_1_ID,
      c.slug,
    );
    expect(res.status).toBe(404);
  });
});
