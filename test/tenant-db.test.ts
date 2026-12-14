import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { forPlatform, forTenant } from "../app/lib/server/tenant-db";
import { schema } from "../app/db";
import { TENANT_1_ID } from "../app/lib/server/tenant";
import { meterD1 } from "../app/lib/server/d1-meter";
import { migrateDb } from "./support/d1";

beforeAll(migrateDb);

describe("T7.1 forTenant", () => {
  it("carries the tenant id and exposes db, prepare and batch", async () => {
    const t = forTenant(env, TENANT_1_ID);
    expect(t.tenantId).toBe(TENANT_1_ID);
    const rows = await t.db
      .select()
      .from(schema.settings)
      .where(eq(schema.settings.tenantId, TENANT_1_ID))
      .limit(1);
    expect(Array.isArray(rows)).toBe(true);
    const one = await t.prepare("SELECT 1 AS n").first<{ n: number }>();
    expect(one?.n).toBe(1);
    const [a, b] = await t.batch([
      t.prepare("SELECT 2 AS n"),
      t.prepare("SELECT ? AS n").bind(3),
    ]);
    expect((a.results[0] as { n: number }).n).toBe(2);
    expect((b.results[0] as { n: number }).n).toBe(3);
  });
  it("delegates 1:1 (one query per prepare, so budgets are unchanged)", async () => {
    const m = meterD1(env);
    const t = forTenant(m.env, TENANT_1_ID);
    await t.prepare("SELECT 1").run();
    await t.batch([t.prepare("SELECT 1"), t.prepare("SELECT 2")]);
    expect(m.used()).toBe(3);
  });
  it.each(["", "  ", null, undefined, 5])(
    "refuses a missing tenant id: %j",
    (id) => {
      expect(() => forTenant(env, id as never)).toThrow(/tenant/i);
    },
  );
});

describe("T7.1 forPlatform (tenant lookup, runs before a tenant is known)", () => {
  it("reads the tenants table", async () => {
    const p = forPlatform(env);
    const rows = await p.db.select().from(schema.tenants);
    expect(rows.some((r) => r.id === TENANT_1_ID)).toBe(true);
  });
});
