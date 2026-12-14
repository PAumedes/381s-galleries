import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getDb, schema } from "../app/db";
import { TENANT_1_ID } from "../app/lib/constants";
import {
  handleBulk,
  handleDownloadTokens,
  serveDownload,
} from "../app/lib/server/downloads";
import type { DriveClient } from "../app/lib/server/drive-types";
import { clearCache } from "./support/cache";
import { migrateDb, resetTables } from "./support/d1";
import { recordingEnv, type Seen } from "./support/recording-db";

/**
 * T7.2f characterization (recorded on the code BEFORE the tenant conversion,
 * tenant #1 alone): the SQL (text and bind shape) of the token, bulk and /dl
 * paths. The conversion may only add the `tenant_id` predicate / binding.
 */
const G = "gggggggg-0000-0000-0000-0000000000f1";
const googleEnv = { ...env, DRIVE_MODE: "google" } as Env;
const db = getDb(env);
const JPEG = new Uint8Array([0xff, 0xd8, 1, 2, 0xff, 0xd9]);
const drive = {
  async streamFile() {
    return new Response(JPEG.slice(), {
      headers: { "Content-Length": String(JPEG.length) },
    });
  },
} as unknown as DriveClient;

beforeAll(migrateDb);
beforeEach(async () => {
  await resetTables(
    "downloads",
    "favorites",
    "visitors",
    "rate_limits",
    "photos",
    "galleries",
  );
  await clearCache();
  await db.insert(schema.galleries).values({
    tenantId: TENANT_1_ID,
    id: G,
    driveFolderId: "f-" + G,
    slug: "boda",
    title: "Boda",
    status: "published",
    requireEmail: false,
    allowBulk: true,
  });
  await db.insert(schema.photos).values(
    ["p1", "p2"].map((id, i) => ({
      tenantId: TENANT_1_ID,
      id,
      galleryId: G,
      baseName: `IMG_${id}`,
      driveHighresId: `hr-${id}`,
      driveWebId: `web-${id}`,
      highresBytes: 1000,
      width: 3000,
      height: 2000,
      sort: i,
    })),
  );
});

const shape = (v: unknown): unknown => {
  if (v === TENANT_1_ID) return "<tenant1>";
  if (typeof v === "number" && v > 1e9) return "<num>";
  if (typeof v === "string" && /^\d{4}-\d\d-\d\dT[\d:]+Z$/.test(v))
    return "<time>";
  if (typeof v === "string" && /[0-9a-f]{8}-[0-9a-f]{4}-/.test(v))
    return v.startsWith("gggggggg")
      ? "<gallery>"
      : v.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "<uuid>");
  if (typeof v === "string" && v.length > 40) return "<long>";
  return v;
};
// The rate limiter prunes old windows at random: not part of the path.
const isPrune = (s: Seen) => s.sql.startsWith("DELETE FROM rate_limits");
const sqlOf = (seen: Seen[]) =>
  seen
    .filter((s) => !isPrune(s))
    .map((s) => ({ sql: s.sql, binds: s.binds.map(shape) }));
const post = (path: string, body: unknown) =>
  new Request(`https://x.test/api/g/boda/${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "CF-Connecting-IP": "9.9.9.9",
    },
    body: JSON.stringify(body),
  });

describe("T7.2f downloads of tenant #1 (golden)", () => {
  it("token, bulk and /dl statements are unchanged apart from the tenant", async () => {
    const out: Record<string, unknown> = {};
    const run = async (name: string, f: (e: Env) => Promise<unknown>) => {
      const { e, seen } = recordingEnv(googleEnv);
      const res = await f(e);
      out[name] = { result: res, sql: sqlOf(seen) };
      return res;
    };
    let url = "";
    await run("tokens", async (e) => {
      const res = await handleDownloadTokens(
        post("download-tokens", { photoIds: ["p1"], variant: "highres" }),
        "boda",
        e,
        TENANT_1_ID,
      );
      const body = (await res.json()) as { tokens: { url: string }[] };
      url = body.tokens[0].url;
      return { status: res.status, tokens: body.tokens.length };
    });
    await run("bulk", async (e) => {
      const res = await handleBulk(
        post("bulk", { scope: "all", variant: "web" }),
        "boda",
        e,
        TENANT_1_ID,
      );
      const body = (await res.json()) as { photoIds: string[] };
      return { status: res.status, photoIds: body.photoIds.length };
    });
    await run("serve", async (e) => {
      const res = await serveDownload(
        new Request("https://x.test" + url, {
          headers: { "CF-Connecting-IP": "9.9.9.9" },
        }),
        url.replace("/dl/", ""),
        e,
        { drive, tenantId: TENANT_1_ID },
      );
      return {
        status: res.status,
        bytes: (await res.arrayBuffer()).byteLength,
      };
    });
    await expect(JSON.stringify(out, null, 2)).toMatchFileSnapshot(
      "./golden/downloads-tenant1.txt",
    );
  });
});
