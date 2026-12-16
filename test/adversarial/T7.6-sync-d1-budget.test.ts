import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { TENANT_1_ID } from "../../app/lib/constants";
import { createMockDrive } from "../../app/lib/server/drive-mock";
import type { MockDrive } from "../../app/lib/server/drive-mock";
import { FOLDER_MIME } from "../../app/lib/server/drive-types";
import type { MockEntry } from "../../app/lib/server/fixtures";
import { runCronTick } from "../../app/lib/server/cron-tick";
import { runSync } from "../../app/lib/server/sync";
import { meterD1 } from "../../app/lib/server/d1-meter";
import { SETTINGS_KEYS } from "../../app/lib/server/settings";
import { resetMockDrive } from "../../app/lib/server/drive-factory";
import { migrateDb, resetTables } from "../support/d1";

const LEGACY = { ...env, DRIVE_MODE: "google" } as Env;
const T = "2026-01-01T00:00:00.000Z";
const f = (id: string, name: string, parentId: string | null): MockEntry => ({
  id,
  name,
  mimeType: FOLDER_MIME,
  modifiedTime: T,
  parentId,
});
function lib(n: number): MockDrive {
  const entries: MockEntry[] = [f("root", "root", null)];
  for (let i = 0; i < n; i++) {
    entries.push(
      f(`a${i}`, `Album ${i}`, "root"),
      f(`h${i}`, "high-res", `a${i}`),
    );
    for (let j = 0; j < 2; j++)
      entries.push({
        id: `p${i}-${j}`,
        name: `IMG_${j}.jpg`,
        mimeType: "image/jpeg",
        modifiedTime: T,
        parentId: `h${i}`,
        width: 2000,
        height: 1000,
      });
  }
  return createMockDrive({ rootId: "root", entries });
}
const reset = async () => {
  resetMockDrive();
  await resetTables(
    "photo_approvals",
    "visitors",
    "photo_versions",
    "delivery_rounds",
    "downloads",
    "gallery_views",
    "photos",
    "galleries",
    "clients",
    "ignored_folders",
    "settings",
    "rate_limits",
  );
  await env.DB.prepare(
    "INSERT INTO settings (tenant_id,key,value) VALUES (?1,?2,'root')",
  )
    .bind(TENANT_1_ID, SETTINGS_KEYS.driveRootId)
    .run();
  await env.DB.prepare(
    "INSERT INTO settings (tenant_id,key,value) VALUES (?1,?2,'enc')",
  )
    .bind(TENANT_1_ID, SETTINGS_KEYS.googleRefreshToken)
    .run();
  await env.DB.prepare(
    "INSERT INTO settings (tenant_id,key,value) VALUES (?1,?2,'0')",
  )
    .bind(TENANT_1_ID, SETTINGS_KEYS.driveChangesToken)
    .run();
};
beforeAll(migrateDb);
beforeEach(reset);

describe("T7.6 the tick spends D1 queries before the sync, which does not know", () => {
  it("any library whose sync fits 50 D1 queries alone still fits 50 inside the tick (legacy tenant #1)", async () => {
    const offenders: string[] = [];
    for (let n = 1; n <= 12; n++) {
      await reset();
      const d1 = meterD1(LEGACY);
      await runSync(d1.env, TENANT_1_ID, { drive: lib(n) });
      const alone = d1.used();
      await reset();
      const d2 = meterD1(LEGACY);
      await runCronTick(d2.env, {
        driveFor: () => lib(n),
        warm: async () => ({ skipped: "idle" }),
      });
      const tick = d2.used();
      if (alone <= 50 && tick > 50)
        offenders.push(`albums=${n} alone=${alone} tick=${tick}`);
    }
    expect(offenders).toEqual([]);
  });
});
