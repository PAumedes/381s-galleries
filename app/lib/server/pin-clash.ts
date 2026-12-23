import { and, asc, eq, isNotNull, ne } from "drizzle-orm";
import { schema } from "../../db";
import type { TFunction } from "../../i18n/t";
import { readablePin } from "./pin-columns";
import { forTenant } from "./tenant-db";
import { inTenant } from "./tenant-scope";

/**
 * Name of a client of this tenant, other than `exceptId`, whose PIN is `pin`,
 * else null. One query, readable copies only: no PBKDF2, and a client whose PIN
 * has no copy is skipped.
 */
async function otherClientUsing(
  env: Env,
  tenantId: string,
  pin: string,
  exceptId: string | null,
): Promise<string | null> {
  const c = schema.clients;
  const others = await forTenant(env, tenantId)
    .db.select({
      id: c.id,
      name: c.name,
      pinHash: c.pinHash,
      pinEnc: c.pinEnc,
    })
    .from(c)
    .where(
      and(
        inTenant(c, tenantId),
        isNotNull(c.pinEnc),
        exceptId ? ne(c.id, exceptId) : undefined,
      ),
    )
    .orderBy(asc(c.name), asc(c.id));
  for (const other of others) {
    const row = { tenantId, table: "clients" as const, rowId: other.id };
    if ((await readablePin(env, row, other)) === pin) return other.name;
  }
  return null;
}

/**
 * The "saved" message of a PIN, plus a warning when another client uses the
 * same PIN (owner: that is the admin's choice, so it never blocks). The PIN
 * itself is never in the text. `clientId`: the client being saved, or the
 * album's own.
 */
export async function withSharedPinWarning(
  env: Env,
  tenantId: string,
  pin: string,
  clientId: string | null,
  t: TFunction,
  saved: string,
): Promise<string> {
  const client = await otherClientUsing(env, tenantId, pin, clientId);
  return client === null
    ? saved
    : `${saved} ${t("admin.msg.pinAlsoClient", { client })}`;
}
