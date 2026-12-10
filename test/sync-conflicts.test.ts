import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { TENANT_1_ID } from "../app/lib/constants";
import { meterD1 } from "../app/lib/server/d1-meter";
import { SYNC_CONFLICT_ATTEMPTS_MAX } from "../app/lib/server/d1-limits";
import { createMockDrive } from "../app/lib/server/drive-mock";
import type { MockDrive } from "../app/lib/server/drive-mock";
import { FOLDER_MIME } from "../app/lib/server/drive-types";
import type { MockEntry } from "../app/lib/server/fixtures";
import { runRecordedSync, runSync } from "../app/lib/server/sync";
import { setupData } from "../app/routes/admin.setup";
import { resetMockDrive } from "../app/lib/server/drive-factory";
import { migrateDb, resetTables } from "./support/d1";

/**
 * T7.2d adversary round: what a folder conflict (a Drive folder another
 * tenant already owns) leaves behind. The note is a per-tenant count, it
 * survives quiet runs and is cleared only by a run that ends with none.
 */
const T1 = TENANT_1_ID;
const T2 = "00000000-0000-4000-8000-000000000002";
const e = { ...env, DRIVE_MODE: "mock", ALLOW_DEV_ADMIN: "1" } as Env;
const NOW = new Date("2026-03-01T12:00:00Z");
const T = "2026-01-01T00:00:00.000Z";
const NOTE = "sync_conflicts";

const run = (s: string, ...b: unknown[]) =>
  env.DB.prepare(s)
    .bind(...b)
    .run();
const all = async (s: string, ...b: unknown[]) =>
  (
    await env.DB.prepare(s)
      .bind(...b)
      .all()
  ).results;
const note = async (t: string) =>
  (
    (await all(
      "SELECT value FROM settings WHERE tenant_id = ?1 AND key = ?2",
      t,
      NOTE,
    )) as { value: string }[]
  )[0]?.value;

const dir = (id: string, name: string, parentId: string | null): MockEntry => ({
  id,
  name,
  mimeType: FOLDER_MIME,
  modifiedTime: T,
  parentId,
});
const album = (rootId: string, fid: string, name: string): MockEntry[] => [
  dir(fid, name, rootId),
  dir(`hr-${fid}`, "high-res", fid),
  {
    id: `img-${fid}`,
    name: "IMG_1.jpg",
    mimeType: "image/jpeg",
    modifiedTime: T,
    parentId: `hr-${fid}`,
    width: 10,
    height: 10,
  },
];
const names = (n: number, prefix: string) =>
  Array.from({ length: n }, (_, i) => `${prefix}${i}`);

/** Tenant A owns every folder `own`; tenant B lists `own` plus `mine`. */
const driveOf = (
  rootId: string,
  folders: string[],
  modified: Record<string, string> = {},
): MockDrive =>
  createMockDrive({
    rootId,
    entries: [
      dir(rootId, "root", null),
      ...folders.flatMap((f) =>
        album(rootId, f, `Name ${f}`).map((en) =>
          en.id === f && modified[f]
            ? { ...en, modifiedTime: modified[f] }
            : en,
        ),
      ),
    ],
  });
const seedRoot = (t: string, rootId: string) =>
  run(
    "INSERT INTO settings (tenant_id, key, value) VALUES (?1, 'drive_root_id', ?2) ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value",
    t,
    rootId,
  );
const galleriesOf = async (t: string) =>
  (
    (await all(
      "SELECT drive_folder_id AS f FROM galleries WHERE tenant_id = ?1 ORDER BY 1",
      t,
    )) as { f: string }[]
  ).map((r) => r.f);

beforeAll(async () => {
  await migrateDb();
  await run("DROP INDEX IF EXISTS settings_key_idx");
  await run("DROP INDEX IF EXISTS rate_limits_key_idx");
  await run(
    "INSERT OR IGNORE INTO tenants (id, subdomain, name, timezone, locale) VALUES (?1, 'dos', 'Dos', 'UTC', 'es')",
    T2,
  );
});
const reset = async () => {
  resetMockDrive();
  await resetTables(
    "photos",
    "galleries",
    "clients",
    "ignored_folders",
    "settings",
  );
  await seedRoot(T1, "root-a");
  await seedRoot(T2, "root-b");
};
beforeEach(reset);

const sync = (t: string, d: MockDrive) =>
  runRecordedSync(e, t, { drive: d, now: NOW });

describe("T7.2d conflict note", () => {
  it("is a per-tenant count with no id or name, and only the conflicted tenant has one", async () => {
    await sync(T1, driveOf("root-a", ["f-1", "f-2"]));
    const r = await sync(T2, driveOf("root-b", ["f-1", "f-2", "f-3"]));
    expect(r.conflicts).toBe(2);
    expect(await note(T2)).toBe("2");
    expect(await note(T1)).toBeUndefined();
    expect(await galleriesOf(T2)).toEqual(["f-3"]);
  });

  it("survives a run while the folders are still taken, and keeps forcing the retry", async () => {
    await sync(T1, driveOf("root-a", ["f-1"]));
    const d = driveOf("root-b", ["f-1", "f-3"]);
    await sync(T2, d);
    const again = await sync(T2, d);
    expect(again.skipped).toBeUndefined(); // rescanned, not "unchanged"
    expect(again.conflicts).toBe(1);
    expect(await note(T2)).toBe("1");
  });

  it("is cleared by the run that ends with no conflict, and then runs are quiet again", async () => {
    await sync(T1, driveOf("root-a", ["f-1"]));
    const d = driveOf("root-b", ["f-1", "f-3"]);
    await sync(T2, d);
    await run("DELETE FROM photos WHERE tenant_id = ?1", T1);
    await run("DELETE FROM galleries WHERE tenant_id = ?1", T1);
    const r = await sync(T2, d);
    expect(r.conflicts).toBeUndefined();
    expect(await galleriesOf(T2)).toEqual(["f-1", "f-3"]);
    expect(await note(T2)).toBeUndefined();
    expect((await sync(T2, d)).skipped).toBe("unchanged");
  });

  it("is not touched by the other tenant's runs", async () => {
    await sync(T1, driveOf("root-a", ["f-1"]));
    await sync(T2, driveOf("root-b", ["f-1"]));
    expect(await note(T2)).toBe("1");
    await run("DELETE FROM photos WHERE tenant_id = ?1", T1);
    await run("DELETE FROM galleries WHERE tenant_id = ?1", T1);
    await sync(T1, driveOf("root-a", ["f-9"]));
    expect(await note(T2)).toBe("1");
    expect(await note(T1)).toBeUndefined();
  });

  it("a normal run costs the same queries as before (no extra read for the note)", async () => {
    const d = driveOf("root-a", ["f-1"]);
    await sync(T1, d);
    const m = meterD1(e);
    const r = await runSync(m.env, T1, { drive: d, now: NOW });
    expect(r.skipped).toBe("unchanged");
    // lock, pending deletes, root, token + note (ONE read), maturing check (2), release
    expect(m.used()).toBe(7);
  });

  it("shows on the setup page (count only) and the manual sync result carries it", async () => {
    await sync(T1, driveOf("root-a", ["f-1"]));
    const r = await sync(T2, driveOf("root-b", ["f-1", "f-3"]));
    expect(r.conflicts).toBe(1);
    const data = await setupData(
      new Request("http://localhost/admin/setup"),
      e,
      T2,
    );
    expect(data.conflicts).toBe(1);
    expect(
      (await setupData(new Request("http://localhost/admin/setup"), e, T1))
        .conflicts,
    ).toBe(0);
    expect(JSON.stringify(data)).not.toContain("f-1");
  });
});

describe("T7.2d conflict attempts are capped (SYNC_CONFLICT_ATTEMPTS_MAX)", () => {
  it("stops creating albums after the cap; the rest wait for the next run", async () => {
    const foreign = names(SYNC_CONFLICT_ATTEMPTS_MAX + 4, "f-x");
    await sync(T1, driveOf("root-a", foreign));
    const d = driveOf("root-b", [...foreign, "f-zz-mine"]);
    const r = await sync(T2, d);
    expect(r.conflicts).toBe(SYNC_CONFLICT_ATTEMPTS_MAX);
    expect(await note(T2)).toBe(String(SYNC_CONFLICT_ATTEMPTS_MAX));
    expect(await galleriesOf(T2)).toEqual([]); // the own album waited too

    // The other account lets go: the next run creates everything, note gone.
    await run("DELETE FROM photos WHERE tenant_id = ?1", T1);
    await run("DELETE FROM galleries WHERE tenant_id = ?1", T1);
    await sync(T2, d);
    expect((await galleriesOf(T2)).length).toBe(foreign.length + 1);
    expect(await note(T2)).toBeUndefined();
  });

  it("D1 queries do not grow with the number of foreign folders past the cap", async () => {
    const queries = async (n: number) => {
      await reset();
      const foreign = names(n, "f-x");
      await sync(T1, driveOf("root-a", foreign));
      const m = meterD1(e);
      await runSync(m.env, T2, {
        drive: driveOf("root-b", foreign),
        now: NOW,
      });
      return m.used();
    };
    const atCap = await queries(SYNC_CONFLICT_ATTEMPTS_MAX);
    expect(await queries(SYNC_CONFLICT_ATTEMPTS_MAX + 10)).toBe(atCap);
  });

  it("the cap only limits CREATES: an existing album still updates after the cap is spent", async () => {
    const foreign = names(SYNC_CONFLICT_ATTEMPTS_MAX + 2, "f-x");
    await sync(T1, driveOf("root-a", foreign));
    await sync(T2, driveOf("root-b", ["f-zz-mine"])); // B's own album exists
    const later = "2026-02-02T00:00:00.000Z";
    const r = await runRecordedSync(e, T2, {
      drive: driveOf("root-b", [...foreign, "f-zz-mine"], {
        "f-zz-mine": later,
      }),
      now: NOW,
      force: true,
    });
    expect(r.conflicts).toBe(SYNC_CONFLICT_ATTEMPTS_MAX);
    const [g] = (await all(
      "SELECT drive_modified_at AS m FROM galleries WHERE tenant_id = ?1",
      T2,
    )) as { m: string }[];
    expect(g.m).toBe(later);
  });
});
