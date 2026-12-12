import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { exchangeCode } from "../../app/lib/server/google-token";
import { saveLogo } from "../../app/lib/server/logo";
import { PNG } from "../logo-fixtures";
import { migrateDb, resetTables } from "../support/d1";
import { clearCache } from "../support/cache";

const e = {
  ...env,
  DRIVE_MODE: "mock",
  TOKEN_KEY: env.TOKEN_KEY,
} as Env;
const BAD: [string, unknown][] = [
  ["empty", ""],
  ["blank", "  "],
  ["undefined", undefined],
];

beforeAll(migrateDb);
beforeEach(async () => {
  await resetTables("settings");
  await clearCache();
});

describe("T7.2h adversary: an invalid tenant is refused BEFORE any side effect", () => {
  for (const [label, bad] of BAD) {
    it(`saveLogo(${label}) never writes to R2`, async () => {
      const put = vi.spyOn(env.CACHE, "put");
      await expect(
        saveLogo(env, bad as string, "on-light", PNG),
      ).rejects.toThrow();
      expect(put).not.toHaveBeenCalled();
      put.mockRestore();
    });

    it(`exchangeCode(${label}) never spends the one-time Google code`, async () => {
      const fetchImpl = vi.fn(async () => new Response("{}", { status: 400 }));
      await expect(
        exchangeCode(
          e as never,
          bad as string,
          "code",
          "https://x/cb",
          fetchImpl,
        ),
      ).rejects.toThrow();
      expect(fetchImpl).not.toHaveBeenCalled();
    });
  }
});
