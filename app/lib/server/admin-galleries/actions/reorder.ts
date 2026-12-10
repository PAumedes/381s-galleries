import { and, eq, inArray, sql } from "drizzle-orm";
import { photoVisible, schema } from "../../../../db";
import type { Db } from "../../../../db";
import type { TFunction } from "../../../../i18n/t";
import { forTenant } from "../../tenant-db";
import { photoSetVersion } from "../edit";
import { inTenant } from "../scope";
import { done, fail, str } from "./shared";
import type { GalleryRow } from "./shared";

type BatchItem = Parameters<Db["batch"]>[0][number];

/** Per id: 1 (WHEN) + 1 (IN) bound params, sort is an inlined integer; +1 gallery id, +1 tenant id = 92 < D1 limit 100. */
export const REORDER_CHUNK = 45;
const ORDER_MAX_CHARS = 2_000_000;

function parseOrder(raw: string): Record<string, string[]> | null {
  if (!raw || raw.length > ORDER_MAX_CHARS) return null;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const out: Record<string, string[]> = Object.create(null);
  for (const [k, ids] of Object.entries(v)) {
    if (!Array.isArray(ids) || ids.some((x) => typeof x !== "string"))
      return null;
    out[k] = ids as string[];
  }
  return out;
}

type CurrentPhoto = { id: string; set: string; sort: number };

/**
 * The sort writes that turn `current` into `order` (only rows whose position
 * changed), or null when `order` is not a permutation of the visible photos
 * within their own sets.
 */
function planWrites(current: CurrentPhoto[], order: Record<string, string[]>) {
  const byId = new Map(current.map((p) => [p.id, p]));
  const seen = new Set<string>();
  const writes: { id: string; sort: number }[] = [];
  for (const [set, ids] of Object.entries(order)) {
    for (const [i, pid] of ids.entries()) {
      const p = byId.get(pid);
      if (!p || p.set !== set || seen.has(pid)) return null;
      seen.add(pid);
      if (p.sort !== i) writes.push({ id: pid, sort: i });
    }
  }
  return seen.size === byId.size ? writes : null;
}

/** One CASE update per chunk of writes (D1 bound-parameter limit). */
function sortStatements(
  db: Db,
  tenantId: string,
  galleryId: string,
  writes: { id: string; sort: number }[],
): BatchItem[] {
  const stmts: BatchItem[] = [];
  for (let i = 0; i < writes.length; i += REORDER_CHUNK) {
    const part = writes.slice(i, i + REORDER_CHUNK);
    const cases = sql.join(
      part.map(
        (w) => sql`WHEN ${w.id} THEN ${sql.raw(String(Math.trunc(w.sort)))}`,
      ),
      sql` `,
    );
    stmts.push(
      db
        .update(schema.photos)
        .set({ sort: sql`CASE ${schema.photos.id} ${cases} END` })
        .where(
          and(
            inTenant(schema.photos, tenantId),
            eq(schema.photos.galleryId, galleryId),
            inArray(
              schema.photos.id,
              part.map((w) => w.id),
            ),
          ),
        ),
    );
  }
  return stmts;
}

export async function reorder(
  env: Env,
  tenantId: string,
  g: GalleryRow,
  f: FormData,
  t: TFunction,
) {
  const intent = "reorder";
  const db = forTenant(env, tenantId).db;
  const order = parseOrder(str(f, "order"));
  if (!order) return fail(intent, t("admin.msg.orderInvalid"));
  const current = await db
    .select({
      id: schema.photos.id,
      set: schema.photos.setName,
      sort: schema.photos.sort,
    })
    .from(schema.photos)
    .where(
      and(
        inTenant(schema.photos, tenantId),
        eq(schema.photos.galleryId, g.id),
        photoVisible,
      ),
    );
  if ((await photoSetVersion(current.map((p) => p.id))) !== str(f, "version"))
    return fail(intent, t("admin.msg.orderStale"), undefined, { stale: true });
  const writes = planWrites(current, order);
  if (!writes) return fail(intent, t("admin.msg.orderInvalid"));

  // All chunks in a single batch (a D1 batch is a transaction), so a failure
  // never leaves a half-applied order.
  const stmts = sortStatements(db, tenantId, g.id, writes);
  if (stmts.length) await db.batch(stmts as [BatchItem, ...BatchItem[]]);
  return done(intent, t("admin.msg.orderSaved"));
}
