import type { TKey } from "../../i18n/t";
import { LOGO_MAX_BYTES, SETUP_BODY_MAX_BYTES, readBodyLimited } from "./logo";
import type { LogoError } from "./logo";

/** Admin message key of each logo validation error (studio and client logos). */
export const LOGO_ERRORS: Record<LogoError, TKey> = {
  empty: "admin.msg.logoMissing",
  too_large: "admin.msg.logoTooLarge",
  unsupported: "admin.msg.logoInvalid",
  corrupt: "admin.msg.logoInvalid",
  svg_unsafe: "admin.msg.logoSvgUnsafe",
};

/**
 * Reads an admin form that may carry a logo file with a hard body cap (null =
 * over the cap; an unparseable body is an empty form). Forms without a file
 * pass a smaller `maxBytes`.
 */
export async function readLogoForm(
  request: Request,
  maxBytes: number = SETUP_BODY_MAX_BYTES,
): Promise<FormData | null> {
  const body = await readBodyLimited(request, maxBytes);
  if (!body) return null;
  try {
    return await new Request(request.url, {
      method: "POST",
      headers: { "Content-Type": request.headers.get("Content-Type") ?? "" },
      body,
    }).formData();
  } catch {
    return new FormData();
  }
}

/** The uploaded `file` field's bytes, or the message key of what is wrong with it. */
export async function readLogoFile(
  form: FormData,
): Promise<{ bytes: Uint8Array<ArrayBuffer> } | { error: TKey }> {
  const file = form.get("file");
  if (typeof file === "string" || file === null || file.size === 0)
    return { error: "admin.msg.logoMissing" };
  if (file.size > LOGO_MAX_BYTES) return { error: "admin.msg.logoTooLarge" };
  return { bytes: new Uint8Array(await file.arrayBuffer()) };
}
