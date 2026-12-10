import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { clearCache } from "./support/cache";
import { migrateDb, resetTables } from "./support/d1";
import { publicPayloads } from "./support/public-payloads";
import { seedSide, T1, TABLES } from "./support/tenant-public";

/**
 * T7.2e characterization (recorded on the code BEFORE the tenant conversion,
 * tenant #1 alone): status, headers, cookie names and JSON of every public
 * entry point. The conversion must not change one byte for tenant #1.
 */
beforeAll(migrateDb);
beforeEach(async () => {
  await resetTables(...TABLES);
  await clearCache();
  await seedSide("a");
});

describe("T7.2e public surface of tenant #1 (golden)", () => {
  it("every public entry point answers byte for byte as before", async () => {
    const out = await publicPayloads("a", T1);
    await expect(JSON.stringify(out, null, 2)).toMatchFileSnapshot(
      "./golden/public-tenant1.json",
    );
  });
});
