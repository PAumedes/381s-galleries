import { and, eq, isNotNull } from "drizzle-orm";
import { schema } from "../../../db";
import type { TFunction } from "../../../i18n/t";
import { PIN_MAX, PIN_MIN, isValidPin } from "../admin-galleries/actions/pin";
import { done, fail, str } from "../admin-galleries/actions/shared";
import { clientOf, inTenant } from "../admin-galleries/scope";
import { withSharedPinWarning } from "../pin-clash";
import { NO_PIN, pinColumns, readablePin } from "../pin-columns";
import { forTenant } from "../tenant-db";
import type { ClientActionResult } from "./errors";

/**
 * Writes both PIN columns of one client; unknown client = 404. The
 * `clients_pin_epoch` trigger (0021) bumps `pin_epoch` when the hash changes
 * (download links carry it). Never logs the PIN.
 */
async function writePin(
  env: Env,
  tenantId: string,
  id: string,
  columns: { pinHash: string | null; pinEnc: string | null },
) {
  const rows = await forTenant(env, tenantId)
    .db.update(schema.clients)
    .set(columns)
    .where(clientOf(tenantId, id))
    .returning({ id: schema.clients.id });
  if (!rows.length) throw new Response("Not found", { status: 404 });
}

/**
 * Title of an album of this client whose own PIN is `pin`, else null. Readable
 * copies only: a PIN saved before them cannot be checked without a PBKDF2 per
 * album, which is not worth it.
 */
async function albumUsing(
  env: Env,
  tenantId: string,
  clientId: string,
  pin: string,
): Promise<string | null> {
  const g = schema.galleries;
  const albums = await forTenant(env, tenantId)
    .db.select({
      id: g.id,
      title: g.title,
      pinHash: g.pinHash,
      pinEnc: g.pinEnc,
    })
    .from(g)
    .where(
      and(inTenant(g, tenantId), eq(g.clientId, clientId), isNotNull(g.pinEnc)),
    );
  for (const album of albums) {
    const row = { tenantId, table: "galleries" as const, rowId: album.id };
    if ((await readablePin(env, row, album)) === pin) return album.title;
  }
  return null;
}

/**
 * Sets or changes the client PIN (same hashing and rules as an album PIN).
 * Unlock cookies and download links carry a fingerprint of the hash: they die
 * with the old one. Every album of the client gets show_on_home = 0.
 */
export async function setPinIntent(
  env: Env,
  tenantId: string,
  id: string,
  f: FormData,
  t: TFunction,
): Promise<ClientActionResult> {
  const pin = str(f, "pin");
  if (!isValidPin(pin))
    return fail("pinSet", t("admin.msg.pinCheck"), {
      pin: t("admin.msg.pinLength", { min: PIN_MIN, max: PIN_MAX }),
    });
  const clash = await albumUsing(env, tenantId, id, pin);
  if (clash !== null)
    return fail("pinSet", t("admin.msg.pinCheck"), {
      pin: t("admin.clients.msg.pinSameAsAlbum", { title: clash }),
    });
  const row = { tenantId, table: "clients" as const, rowId: id };
  await writePin(env, tenantId, id, await pinColumns(env, row, pin));
  // Keeps the stored home flag honest: a client-PIN album is never on the home,
  // and must not reappear there if the PIN is removed later (the owner turns it on).
  await forTenant(env, tenantId)
    .db.update(schema.galleries)
    .set({ showOnHome: false })
    .where(
      and(
        inTenant(schema.galleries, tenantId),
        eq(schema.galleries.clientId, id),
      ),
    );
  const saved = t("admin.clients.msg.pinSaved");
  return done(
    "pinSet",
    await withSharedPinWarning(env, tenantId, pin, id, t, saved),
  );
}

export async function removePinIntent(
  env: Env,
  tenantId: string,
  id: string,
  t: TFunction,
): Promise<ClientActionResult> {
  await writePin(env, tenantId, id, NO_PIN);
  return done("pinRemove", t("admin.clients.msg.pinRemoved"));
}
