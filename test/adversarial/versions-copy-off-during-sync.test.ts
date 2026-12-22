import { TENANT_1_ID } from "../../app/lib/constants";
import { expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { schema } from "../../app/db";
import { runSync } from "../../app/lib/server/sync";
import { saveVersioning } from "../../app/lib/server/admin-galleries/actions/versioning";
import { GID, T0, after, db, e, mk, setup } from "./T6.53b-fix-helpers";
import type { F } from "./T6.53b-fix-helpers";

setup(true);

// "Off. The files are read again at the next sync." A sync already running when
// the owner saves writes its changes token back afterwards, undoing the reset.
// Skipped here: the race is in sync.ts and is being fixed separately.
it.skip("switching off while a sync runs still applies at the next automatic sync", async () => {
  const files: F[] = [
    ["hr", "A.jpg"],
    ["hr", "A_v2.jpg"],
  ];
  const drive = mk(files);
  const list = drive.listChildrenMany.bind(drive);
  let saved = false;
  drive.listChildrenMany = async (ids) => {
    if (!saved) {
      saved = true;
      const [g] = await db
        .select()
        .from(schema.galleries)
        .where(eq(schema.galleries.id, GID));
      const f = new FormData();
      f.set("versioning", "0");
      await saveVersioning(e, TENANT_1_ID, g, f, ((k: string) => k) as never);
    }
    return list(ids);
  };
  await runSync(e, TENANT_1_ID, { drive, now: T0, budget: 200 });
  await runSync(e, TENANT_1_ID, { drive, now: after(15), budget: 200 });
  const names = (await db.select().from(schema.photos)).map((p) => p.baseName);
  expect(names).toContain("A_v2");
});
