import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { migrateDb } from "../support/d1";

beforeAll(migrateDb);
const ins = (sub: string, host: string | null = null) =>
  env.DB.prepare(
    "INSERT INTO tenants (id, subdomain, name, timezone, locale, custom_host) VALUES (?, ?, 'N', 'UTC', 'es', ?)",
  )
    .bind(crypto.randomUUID(), sub, host)
    .run();

describe("T7.1 adversarial: tenants CHECK constraints", () => {
  it("rejects a subdomain with an embedded NUL (length() and GLOB stop at NUL)", async () => {
    await expect(ins("ok\u0000" + "<A>".repeat(40))).rejects.toThrow();
  });
  it("rejects a custom_host with an embedded NUL", async () => {
    await expect(ins("nulhost", "evil.com\u0000.x_Y")).rejects.toThrow();
  });
  it.each(["www", "admin", "api", "app", "mail", "static", "img", "dl"])(
    "rejects the reserved subdomain %s (it can never resolve)",
    async (s) => {
      await expect(ins(s)).rejects.toThrow();
    },
  );
});
