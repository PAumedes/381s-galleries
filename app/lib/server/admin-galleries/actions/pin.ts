import { and, eq } from "drizzle-orm";
import { isExpired } from "../../time";
import { schema } from "../../../../db";
import type { TFunction } from "../../../../i18n/t";
import { PIN_MAX, PIN_MIN } from "../../../pin-rules";
import { withSharedPinWarning } from "../../pin-clash";
import { isStoredPin, NO_PIN, pinColumns } from "../../pin-columns";
import { forTenant } from "../../tenant-db";
import { galleryOf, inTenant } from "../scope";
import { CONTROL_RE, done, fail, str } from "./shared";
import type { GalleryRow } from "./shared";

export { PIN_MAX, PIN_MIN };

/** Album and client PINs share one rule: 6 to 32 characters, no control characters. */
export const isValidPin = (pin: string) =>
  pin.length >= PIN_MIN && pin.length <= PIN_MAX && !CONTROL_RE.test(pin);

/**
 * What still gates the album once its own PIN is gone: "closed" first (draft,
 * archived or expired: visitors get the unavailable page whatever PINs exist),
 * then "client" (its client has a PIN, so visitors are still asked), else
 * "open" (anyone with the link). Read after
 * the update, so the message never promises more than is true.
 */
async function gateAfterRemoval(
  env: Env,
  tenantId: string,
  galleryId: string,
): Promise<"client" | "open" | "closed"> {
  const [row] = await forTenant(env, tenantId)
    .db.select({
      status: schema.galleries.status,
      expiresAt: schema.galleries.expiresAt,
      clientId: schema.galleries.clientId,
      clientPin: schema.clients.pinHash,
    })
    .from(schema.galleries)
    .leftJoin(
      schema.clients,
      and(
        eq(schema.galleries.clientId, schema.clients.id),
        inTenant(schema.clients, tenantId),
      ),
    )
    .where(galleryOf(tenantId, galleryId));
  // Unavailable albums show the unavailable page, never a PIN prompt.
  if (!row || row.status !== "published" || isExpired(row.expiresAt))
    return "closed";
  return row.clientPin ? "client" : "open";
}

const REMOVED_MESSAGE = {
  open: "admin.msg.pinRemovedOpen",
  client: "admin.msg.pinRemovedClient",
  closed: "admin.msg.pinRemoved",
} as const;

/** True when `pin` is the PIN of the album's client. */
async function isClientPin(
  env: Env,
  tenantId: string,
  clientId: string | null,
  pin: string,
): Promise<boolean> {
  if (!clientId) return false;
  const c = schema.clients;
  const [client] = await forTenant(env, tenantId)
    .db.select({ pinHash: c.pinHash, pinEnc: c.pinEnc })
    .from(c)
    .where(and(inTenant(c, tenantId), eq(c.id, clientId)));
  const row = { tenantId, table: "clients" as const, rowId: clientId };
  return !!client && isStoredPin(env, pin, row, client);
}

export async function savePin(
  env: Env,
  tenantId: string,
  g: GalleryRow,
  f: FormData,
  t: TFunction,
) {
  const intent = "pin";
  const mode = str(f, "mode");
  const db = forTenant(env, tenantId).db;
  if (mode === "remove") {
    await db
      .update(schema.galleries)
      .set(NO_PIN)
      .where(galleryOf(tenantId, g.id));
    const gate = await gateAfterRemoval(env, tenantId, g.id);
    return done(intent, t(REMOVED_MESSAGE[gate]));
  }
  if (mode !== "set") return fail(intent, t("admin.msg.unknownAction"));
  const pin = str(f, "pin");
  if (!isValidPin(pin))
    return fail(intent, t("admin.msg.pinCheck"), {
      pin: t("admin.msg.pinLength", { min: PIN_MIN, max: PIN_MAX }),
    });
  // Either PIN unlocks: the client's PIN here would open all its albums.
  if (await isClientPin(env, tenantId, g.clientId, pin))
    return fail(intent, t("admin.msg.pinCheck"), {
      pin: t("admin.msg.pinSameAsClient"),
    });
  const columns = await pinColumns(
    env,
    { tenantId, table: "galleries", rowId: g.id },
    pin,
  );
  // Sessions and download tokens carry pinFingerprint(pin_hash): they die with the old hash.
  await db
    .update(schema.galleries)
    .set({ ...columns, showOnHome: false })
    .where(galleryOf(tenantId, g.id));
  const saved = t("admin.msg.pinSaved");
  return done(
    intent,
    await withSharedPinWarning(env, tenantId, pin, g.clientId, t, saved),
  );
}
