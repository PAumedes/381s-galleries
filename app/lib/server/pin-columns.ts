import { hashPin, verifyPin } from "./crypto";
import { openPinCopy, sealPinCopy, type PinCopyRef } from "./token-crypto";

type PinRow = Omit<PinCopyRef, "pinHash">;

const SEAL_FAILED =
  "pin copy: encryption failed, PIN saved without a readable copy";

/** Both PIN columns of a removed PIN. */
export const NO_PIN = { pinHash: null, pinEnc: null };

/**
 * Both PIN columns of a new PIN, written together by every writer. The readable
 * copy is display only: if it cannot be made (TOKEN_KEY misconfigured) the PIN
 * is still set, with no copy.
 */
export async function pinColumns(env: Env, row: PinRow, pin: string) {
  const pinHash = await hashPin(pin);
  const pinEnc = await sealPinCopy(pin, env.TOKEN_KEY, {
    ...row,
    pinHash,
  }).catch(() => {
    // Fixed text on purpose: nothing of the PIN or the row goes to the log.
    console.error(SEAL_FAILED);
    return null;
  });
  return { pinHash, pinEnc };
}

/**
 * The PIN for the admin page, or null when there is nothing readable: no PIN,
 * set before the copy existed, TOKEN_KEY changed, or a copy that does not
 * belong to this row and hash.
 */
export async function readablePin(
  env: Env,
  row: PinRow,
  stored: { pinHash: string | null; pinEnc: string | null },
): Promise<string | null> {
  const { pinHash, pinEnc } = stored;
  if (!pinHash || !pinEnc) return null;
  return openPinCopy(pinEnc, env.TOKEN_KEY, { ...row, pinHash }).catch(
    () => null,
  );
}

/**
 * Whether `pin` is the PIN stored in this row: by its readable copy (cheap),
 * else one PBKDF2 verification. False when the row has no PIN.
 */
export async function isStoredPin(
  env: Env,
  pin: string,
  row: PinRow,
  stored: { pinHash: string | null; pinEnc: string | null },
): Promise<boolean> {
  if (!stored.pinHash) return false;
  const copy = await readablePin(env, row, stored);
  return copy === null ? verifyPin(pin, stored.pinHash) : copy === pin;
}

/**
 * The first of `rows` whose readable copy is `pin`, else undefined. Copies
 * only, never a PBKDF2: a row without one does not match.
 */
export async function firstWithPin<
  R extends { id: string; pinHash: string | null; pinEnc: string | null },
>(
  env: Env,
  tenantId: string,
  table: PinRow["table"],
  rows: R[],
  pin: string,
): Promise<R | undefined> {
  for (const stored of rows) {
    const row = { tenantId, table, rowId: stored.id };
    if ((await readablePin(env, row, stored)) === pin) return stored;
  }
  return undefined;
}
