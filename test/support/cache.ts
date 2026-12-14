import { env } from "cloudflare:workers";
import { TENANT_1_ID } from "../../app/lib/constants";

/** Delete every object in the test R2 cache bucket (all pages). */
export async function clearCache(): Promise<void> {
  let cursor: string | undefined;
  do {
    const page = await env.CACHE.list({ cursor });
    if (page.objects.length > 0)
      await env.CACHE.delete(page.objects.map((o) => o.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}

/** Tenant #1's R2 keys carry its prefix since T7.3: `K("p1/thumb")` is the key the app writes. */
export const T1_KEYS = `t/${TENANT_1_ID}/`;
export const K = (name: string) => `${T1_KEYS}${name}`;
/** A listed key without tenant #1's prefix (other keys unchanged), so expectations read as entry names. */
export const stripT1 = (key: string) =>
  key.startsWith(T1_KEYS) ? key.slice(T1_KEYS.length) : key;
