import { migrateDb } from "../support/d1";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";

describe("T0r2 adversarial: schema", () => {
  beforeAll(async () => {
    await migrateDb();
    for (const n of ["a", "b"]) {
      await env.DB.prepare(
        "INSERT INTO galleries (tenant_id, id, drive_folder_id, slug, title) VALUES ('00000000-0000-4000-8000-000000000001', ?,?,?,'T')",
      )
        .bind(`r2g-${n}`, `r2f-${n}`, `r2s-${n}`)
        .run();
    }
    await env.DB.prepare(
      "INSERT INTO photos (tenant_id, id, gallery_id, base_name, drive_highres_id) VALUES ('00000000-0000-4000-8000-000000000001', 'r2p-b','r2g-b','x','d')",
    ).run();
  });

  it("galleries.cover_photo_id cannot reference a photo of another gallery", async () => {
    await expect(
      env.DB.prepare(
        "UPDATE galleries SET cover_photo_id='r2p-b' WHERE id='r2g-a'",
      ).run(),
    ).rejects.toThrow();
  });

  it("boolean flags are constrained to 0/1", async () => {
    await expect(
      env.DB.prepare(
        "UPDATE galleries SET allow_highres=7 WHERE id='r2g-a'",
      ).run(),
    ).rejects.toThrow();
  });

  it("empty slug is rejected", async () => {
    await expect(
      env.DB.prepare(
        "INSERT INTO galleries (tenant_id, id, drive_folder_id, slug, title) VALUES ('00000000-0000-4000-8000-000000000001', 'r2g-c','r2f-c','','T')",
      ).run(),
    ).rejects.toThrow();
  });
});
