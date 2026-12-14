import { migrateDb, resetTables } from "../support/d1";
import { env } from "cloudflare:workers";
import { beforeAll, expect, it } from "vitest";
import { getDb, schema } from "../../app/db";
import { TENANT_1_ID as T1 } from "../../app/lib/constants";
import { activityQuery } from "../../app/lib/server/activity";

const db = getDb(env);
beforeAll(async () => {
  await migrateDb();
});

it("activity of gallery A never shows an email of a visitor that belongs to gallery B", async () => {
  await resetTables("downloads", "visitors", "galleries");
  for (const [id, slug] of [
    ["gA", "a"],
    ["gB", "b"],
  ])
    await db.insert(schema.galleries).values({
      tenantId: T1,
      id,
      driveFolderId: "f" + id,
      slug,
      title: slug,
      status: "published",
    });
  await db.insert(schema.visitors).values({
    tenantId: T1,
    id: "vB",
    galleryId: "gB",
    email: "secret@b.example",
  });
  await db.insert(schema.downloads).values({
    tenantId: T1,
    id: "d1",
    galleryId: "gA",
    visitorId: "vB",
    variant: "web",
    kind: "single",
  });
  const rows = await activityQuery(db, T1, "gA");
  expect(rows).toHaveLength(1);
  expect(rows[0].email).toBeNull();
});
