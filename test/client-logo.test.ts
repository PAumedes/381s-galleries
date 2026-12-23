import { TENANT_1_ID } from "../app/lib/constants";
import { env } from "cloudflare:workers";
import { RouterContextProvider } from "react-router";
import { tenantContext } from "../app/lib/server/context";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { es } from "../app/i18n/es";
import { clientAction, clientEditData } from "../app/lib/server/admin-clients";
import {
  CLIENT_LOGO_R2_PREFIX,
  removeClientLogo,
  saveClientLogo,
  serveClientLogo,
} from "../app/lib/server/client-logo";
import { clientLogoPath } from "../app/lib/client-logo-url";
import {
  createClient,
  deleteClient,
  getClient,
  updateClient,
} from "../app/lib/server/clients";
import { LOGO_MAX_BYTES } from "../app/lib/server/logo";
import { loader as logoLoader } from "../app/routes/brand.client-logo.$client";
import routes from "../app/routes";
import { clearCache } from "./support/cache";
import { migrateDb, resetTables } from "./support/d1";
import { GIF, JPEG, PNG, WEBP, bytes, multipart, svg } from "./logo-fixtures";

/** Tenant #1's client-logo keys live under its prefix (T7.3). */
const T1_CLIENT_LOGOS = `t/${TENANT_1_ID}/${CLIENT_LOGO_R2_PREFIX}`;
const tenantCtx = () => {
  const ctx = new RouterContextProvider();
  ctx.set(tenantContext, { id: TENANT_1_ID } as never);
  return ctx;
};
const e = { ...env, DRIVE_MODE: "mock", ALLOW_DEV_ADMIN: "1" } as Env;
const nonAdmin = { ...e, ALLOW_DEV_ADMIN: "0" } as Env;
const BASE = "http://localhost";

beforeAll(migrateDb);
beforeEach(async () => {
  await resetTables("galleries", "clients");
  await clearCache();
});

const logoRow = (id: string) =>
  env.DB.prepare("SELECT logo_type, logo_v FROM clients WHERE id = ?1")
    .bind(id)
    .first<{ logo_type: string | null; logo_v: string | null }>();
const keys = async () =>
  (await env.CACHE.list({ prefix: T1_CLIENT_LOGOS })).objects.map((o) => o.key);
const versionOf = async (id: string) => (await logoRow(id))!.logo_v!;
const NONE = { logo_type: null, logo_v: null };

describe("T6.61 client logo: saveClientLogo validation (same rules as the studio logo)", () => {
  it.each([
    ["png", PNG, "image/png"],
    ["jpeg", JPEG, "image/jpeg"],
    ["webp", WEBP, "image/webp"],
    ["svg", bytes(svg()), "image/svg+xml"],
  ] as const)(
    "accepts a valid %s and stores it under a versioned key",
    async (_n, data, type) => {
      const c = await createClient(e, TENANT_1_ID, { name: "Acme" });
      expect(await saveClientLogo(e, TENANT_1_ID, c.id, data)).toEqual({
        ok: true,
        type,
      });
      const row = await logoRow(c.id);
      expect(row?.logo_type).toBe(type);
      expect(row?.logo_v).toMatch(/^[0-9a-f]{16}$/);
      expect(await keys()).toEqual([
        `${T1_CLIENT_LOGOS}${c.id}-${row!.logo_v}`,
      ]);
    },
  );

  it.each([
    ["empty", bytes(), "empty"],
    ["gif", GIF, "unsupported"],
    ["html", bytes("<!doctype html><script>alert(1)</script>"), "unsupported"],
    ["truncated png", PNG.slice(0, 20), "corrupt"],
    ["png + trailing script", bytes(PNG, "<svg onload=alert(1)>"), undefined],
    ["svg with script", bytes(svg("<script>alert(1)</script>")), "svg_unsafe"],
    ["svg with onload", bytes(svg("", ' onload="alert(1)"')), "svg_unsafe"],
    [
      "svg with external image",
      bytes(svg('<image href="https://evil.example/x.png"/>')),
      "svg_unsafe",
    ],
    ["over 512 KB", new Uint8Array(LOGO_MAX_BYTES + 1), "too_large"],
  ] as const)(
    "refuses %s: nothing stored, nothing changed",
    async (_n, data, error) => {
      const c = await createClient(e, TENANT_1_ID, { name: "Acme" });
      const res = await saveClientLogo(
        e,
        TENANT_1_ID,
        c.id,
        data as Uint8Array<ArrayBuffer>,
      );
      expect(res.ok).toBe(false);
      if (error && !res.ok) expect(res.error).toBe(error);
      expect(await logoRow(c.id)).toEqual(NONE);
      expect(await keys()).toEqual([]);
    },
  );

  it("an unknown client is notFound and leaves no object behind", async () => {
    await expect(
      saveClientLogo(e, TENANT_1_ID, "nope", PNG),
    ).rejects.toMatchObject({
      code: "notFound",
    });
    expect(await keys()).toEqual([]);
  });
});

describe("T6.61 client logo: replace, remove, delete client", () => {
  it("replacing purges the old object and keeps exactly one (one logo per client)", async () => {
    const c = await createClient(e, TENANT_1_ID, { name: "Acme" });
    await saveClientLogo(e, TENANT_1_ID, c.id, PNG);
    const first = await versionOf(c.id);
    await saveClientLogo(e, TENANT_1_ID, c.id, JPEG);
    const second = await versionOf(c.id);
    expect(second).not.toBe(first);
    expect((await logoRow(c.id))?.logo_type).toBe("image/jpeg");
    expect(await keys()).toEqual([`${T1_CLIENT_LOGOS}${c.id}-${second}`]);
  });

  it("uploading the same file twice leaves exactly one object, the one the row names", async () => {
    const c = await createClient(e, TENANT_1_ID, { name: "Acme" });
    await saveClientLogo(e, TENANT_1_ID, c.id, PNG);
    await saveClientLogo(e, TENANT_1_ID, c.id, PNG);
    expect(await keys()).toEqual([
      `${T1_CLIENT_LOGOS}${c.id}-${await versionOf(c.id)}`,
    ]);
  });

  it("the version is random, not a hash of the file (a known file cannot be used to guess it)", async () => {
    const a = await createClient(e, TENANT_1_ID, { name: "A" });
    const b = await createClient(e, TENANT_1_ID, { name: "B" });
    await saveClientLogo(e, TENANT_1_ID, a.id, PNG);
    await saveClientLogo(e, TENANT_1_ID, b.id, PNG);
    expect(await versionOf(a.id)).not.toBe(await versionOf(b.id));
  });

  it("a refused replacement keeps the current logo", async () => {
    const c = await createClient(e, TENANT_1_ID, { name: "Acme" });
    await saveClientLogo(e, TENANT_1_ID, c.id, PNG);
    const v = await versionOf(c.id);
    await saveClientLogo(e, TENANT_1_ID, c.id, GIF);
    expect(await versionOf(c.id)).toBe(v);
    expect(await keys()).toHaveLength(1);
  });

  it("removeClientLogo clears the row and deletes the object; a second call is a no-op", async () => {
    const c = await createClient(e, TENANT_1_ID, { name: "Acme" });
    await saveClientLogo(e, TENANT_1_ID, c.id, PNG);
    await removeClientLogo(e, TENANT_1_ID, c.id);
    expect(await logoRow(c.id)).toEqual(NONE);
    expect(await keys()).toEqual([]);
    await removeClientLogo(e, TENANT_1_ID, c.id);
  });

  it("removing one client's logo leaves the other client's alone", async () => {
    const a = await createClient(e, TENANT_1_ID, { name: "A" });
    const b = await createClient(e, TENANT_1_ID, { name: "B" });
    await saveClientLogo(e, TENANT_1_ID, a.id, PNG);
    await saveClientLogo(e, TENANT_1_ID, b.id, PNG);
    await removeClientLogo(e, TENANT_1_ID, a.id);
    expect(await keys()).toEqual([
      `${T1_CLIENT_LOGOS}${b.id}-${await versionOf(b.id)}`,
    ]);
  });

  it("deleting the client deletes its logo object (no orphan); other clients keep theirs", async () => {
    const a = await createClient(e, TENANT_1_ID, { name: "A" });
    const b = await createClient(e, TENANT_1_ID, { name: "B" });
    await saveClientLogo(e, TENANT_1_ID, a.id, PNG);
    await saveClientLogo(e, TENANT_1_ID, b.id, PNG);
    await deleteClient(e, TENANT_1_ID, a.id);
    expect(await getClient(e, TENANT_1_ID, a.id)).toBeNull();
    expect(await keys()).toEqual([
      `${T1_CLIENT_LOGOS}${b.id}-${await versionOf(b.id)}`,
    ]);
  });

  it("deleting a client without a logo touches no R2 object", async () => {
    const a = await createClient(e, TENANT_1_ID, { name: "A" });
    const b = await createClient(e, TENANT_1_ID, { name: "B" });
    await saveClientLogo(e, TENANT_1_ID, b.id, PNG);
    await deleteClient(e, TENANT_1_ID, a.id);
    expect(await keys()).toHaveLength(1);
  });

  it("renaming the client's slug keeps the logo", async () => {
    const c = await createClient(e, TENANT_1_ID, {
      name: "A",
      slug: "old-slug",
    });
    await saveClientLogo(e, TENANT_1_ID, c.id, PNG);
    const v = await versionOf(c.id);
    await updateClient(e, TENANT_1_ID, c.id, { slug: "new-slug" });
    expect(await versionOf(c.id)).toBe(v);
    expect(await keys()).toHaveLength(1);
  });

  it("orphan audit: after any mix of operations every stored client-logo object is named by a client row", async () => {
    const a = await createClient(e, TENANT_1_ID, { name: "A" });
    const b = await createClient(e, TENANT_1_ID, { name: "B" });
    const c = await createClient(e, TENANT_1_ID, { name: "C" });
    for (const x of [a, b, c]) await saveClientLogo(e, TENANT_1_ID, x.id, PNG);
    await saveClientLogo(e, TENANT_1_ID, a.id, JPEG);
    await removeClientLogo(e, TENANT_1_ID, b.id);
    await deleteClient(e, TENANT_1_ID, c.id);
    const named = (
      await env.DB.prepare(
        "SELECT id, logo_v FROM clients WHERE logo_v IS NOT NULL",
      ).all<{ id: string; logo_v: string }>()
    ).results.map((r) => `${T1_CLIENT_LOGOS}${r.id}-${r.logo_v}`);
    expect((await keys()).sort()).toEqual(named.sort());
    expect(named).toHaveLength(1);
  });
});

describe("T6.61 client logo: serving /brand/client-logo/:client?v=", () => {
  const get = (slug: string, qs = "") =>
    serveClientLogo(
      new Request(`${BASE}/brand/client-logo/${slug}${qs}`),
      e,
      TENANT_1_ID,
      slug,
    );

  it("serves the file only with the exact current version; inert headers, private cache", async () => {
    const c = await createClient(e, TENANT_1_ID, {
      name: "Acme",
      slug: "acme",
    });
    await saveClientLogo(e, TENANT_1_ID, c.id, PNG);
    const v = await versionOf(c.id);
    const res = await get("acme", `?v=${v}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("image/png");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("Content-Security-Policy")).toBe(
      "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    );
    expect(res.headers.get("Cross-Origin-Resource-Policy")).toBe("same-origin");
    const cc = res.headers.get("Cache-Control")!;
    expect(cc).toContain("immutable");
    expect(cc).toContain("private");
    expect(cc).not.toContain("public");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(PNG);
  });

  it("the slug is matched case-insensitively", async () => {
    const c = await createClient(e, TENANT_1_ID, {
      name: "Acme",
      slug: "acme",
    });
    await saveClientLogo(e, TENANT_1_ID, c.id, PNG);
    expect((await get("ACME", `?v=${await versionOf(c.id)}`)).status).toBe(200);
  });

  it("is not enumerable: no version, a wrong version, a stale version and a guessed slug or id are all the same 404", async () => {
    const c = await createClient(e, TENANT_1_ID, {
      name: "Acme",
      slug: "acme",
    });
    await saveClientLogo(e, TENANT_1_ID, c.id, PNG);
    const stale = await versionOf(c.id);
    await saveClientLogo(e, TENANT_1_ID, c.id, JPEG);
    const current = await versionOf(c.id);
    const bodies = new Set<string>();
    for (const [slug, qs] of [
      ["acme", ""],
      ["acme", "?v="],
      ["acme", "?v=0000000000000000"],
      ["acme", `?v=${stale}`],
      ["acme", `?v=${current}&v=${stale}`],
      ["nobody", `?v=${current}`],
      [c.id, `?v=${current}`],
    ] as const) {
      const res = await get(slug, qs);
      expect(res.status).toBe(404);
      expect(res.headers.get("Cache-Control")).toContain("no-store");
      bodies.add(await res.text());
    }
    expect(bodies.size).toBe(1);
  });

  it("a client without a logo, a removed logo and a deleted client are 404", async () => {
    const c = await createClient(e, TENANT_1_ID, {
      name: "Acme",
      slug: "acme",
    });
    expect((await get("acme", "?v=0123456789abcdef")).status).toBe(404);
    await saveClientLogo(e, TENANT_1_ID, c.id, PNG);
    const v = await versionOf(c.id);
    await removeClientLogo(e, TENANT_1_ID, c.id);
    expect((await get("acme", `?v=${v}`)).status).toBe(404);
    await saveClientLogo(e, TENANT_1_ID, c.id, PNG);
    const v2 = await versionOf(c.id);
    await deleteClient(e, TENANT_1_ID, c.id);
    expect((await get("acme", `?v=${v2}`)).status).toBe(404);
  });

  it("a tampered type column or a missing object is 404 (never a guessed Content-Type)", async () => {
    const c = await createClient(e, TENANT_1_ID, {
      name: "Acme",
      slug: "acme",
    });
    await saveClientLogo(e, TENANT_1_ID, c.id, PNG);
    const v = await versionOf(c.id);
    await env.DB.prepare(
      "UPDATE clients SET logo_type = 'text/html' WHERE id = ?1",
    )
      .bind(c.id)
      .run();
    expect((await get("acme", `?v=${v}`)).status).toBe(404);
    await env.DB.prepare(
      "UPDATE clients SET logo_type = 'image/png' WHERE id = ?1",
    )
      .bind(c.id)
      .run();
    await env.CACHE.delete(`${T1_CLIENT_LOGOS}${c.id}-${v}`);
    expect((await get("acme", `?v=${v}`)).status).toBe(404);
  });

  it("is wired as a public route", async () => {
    const c = await createClient(e, TENANT_1_ID, {
      name: "Acme",
      slug: "acme",
    });
    await saveClientLogo(e, TENANT_1_ID, c.id, PNG);
    const res = (await logoLoader({
      request: new Request(
        `${BASE}${clientLogoPath("acme", await versionOf(c.id))}`,
      ),
      params: { client: "acme" },
      context: tenantCtx(),
    } as never)) as Response;
    expect(res.status).toBe(200);
    expect(JSON.stringify(routes)).toContain("brand/client-logo/:client");
  });

  it("clientLogoPath builds the cache-busted URL from slug and version only", () => {
    expect(clientLogoPath("acme", "0123456789abcdef")).toBe(
      "/brand/client-logo/acme?v=0123456789abcdef",
    );
  });
});

describe("T6.61 client logo: admin intents", () => {
  const post = (
    id: string,
    fields: Parameters<typeof multipart>[0],
    headers: HeadersInit = {},
  ) => multipart(fields, headers, `${BASE}/admin/clients/${id}`);
  const file = (data: Uint8Array, name = "logo.png", type = "image/png") => ({
    name,
    type,
    data,
  });
  const set = (id: string, data: Uint8Array, h: HeadersInit = {}, en = e) =>
    clientAction(
      post(id, { intent: "logoSet", file: file(data) }, h),
      en,
      TENANT_1_ID,
      id,
    );
  const thrownStatus = async (p: Promise<unknown>) =>
    ((await p.catch((x) => x)) as Response).status;
  const editData = (id: string) =>
    clientEditData(
      new Request(`${BASE}/admin/clients/${id}`),
      e,
      TENANT_1_ID,
      id,
    );

  it("uploads, then the edit loader reports the version (never the R2 key)", async () => {
    const c = await createClient(e, TENANT_1_ID, { name: "Acme" });
    expect(await set(c.id, PNG)).toMatchObject({
      intent: "logoSet",
      ok: true,
    });
    const d = await editData(c.id);
    expect(d.client.logoV).toBe(await versionOf(c.id));
    expect(JSON.stringify(d)).not.toContain("brand/client-logo");
  });

  it("the edit loader has logoV = null without a logo", async () => {
    const c = await createClient(e, TENANT_1_ID, { name: "Acme" });
    expect((await editData(c.id)).client.logoV).toBeNull();
  });

  it("refuses with a localized message: missing, empty, too large, invalid, unsafe svg", async () => {
    const c = await createClient(e, TENANT_1_ID, { name: "Acme" });
    const bad = (key: keyof typeof es) => ({
      intent: "logoSet",
      ok: false,
      error: es[key],
    });
    expect(
      await clientAction(
        post(c.id, { intent: "logoSet" }),
        e,
        TENANT_1_ID,
        c.id,
      ),
    ).toMatchObject(bad("admin.msg.logoMissing"));
    expect(await set(c.id, bytes())).toMatchObject(
      bad("admin.msg.logoMissing"),
    );
    expect(await set(c.id, new Uint8Array(LOGO_MAX_BYTES + 1))).toMatchObject(
      bad("admin.msg.logoTooLarge"),
    );
    expect(await set(c.id, GIF)).toMatchObject(bad("admin.msg.logoInvalid"));
    expect(
      await set(c.id, bytes(svg("<script>alert(1)</script>"))),
    ).toMatchObject(bad("admin.msg.logoSvgUnsafe"));
    expect(await logoRow(c.id)).toEqual(NONE);
    expect(await keys()).toEqual([]);
  });

  it("a body far over the cap is refused before it is parsed", async () => {
    const c = await createClient(e, TENANT_1_ID, { name: "Acme" });
    const r = await set(c.id, new Uint8Array(LOGO_MAX_BYTES * 3));
    expect(r).toMatchObject({
      ok: false,
      error: es["admin.msg.logoTooLarge"],
    });
    expect(await keys()).toEqual([]);
  });

  it("the filename and declared type do not matter: the bytes decide", async () => {
    const c = await createClient(e, TENANT_1_ID, { name: "Acme" });
    const r = await clientAction(
      post(c.id, {
        intent: "logoSet",
        file: file(PNG, "evil.svg", "image/svg+xml"),
      }),
      e,
      TENANT_1_ID,
      c.id,
    );
    expect(r).toMatchObject({ ok: true });
    expect((await logoRow(c.id))?.logo_type).toBe("image/png");
  });

  it("remove clears it; remove without a logo is a harmless success; unknown client is 404", async () => {
    const c = await createClient(e, TENANT_1_ID, { name: "Acme" });
    await set(c.id, PNG);
    const rm = () =>
      clientAction(post(c.id, { intent: "logoRemove" }), e, TENANT_1_ID, c.id);
    expect(await rm()).toMatchObject({ intent: "logoRemove", ok: true });
    expect(await keys()).toEqual([]);
    expect(await rm()).toMatchObject({ ok: true });
    expect(
      await thrownStatus(
        clientAction(
          post("nope", { intent: "logoRemove" }),
          e,
          TENANT_1_ID,
          "nope",
        ),
      ),
    ).toBe(404);
    expect(await thrownStatus(set("nope", PNG))).toBe(404);
    expect(await keys()).toEqual([]);
  });

  it("requires the admin and refuses cross-site posts, changing nothing", async () => {
    const c = await createClient(e, TENANT_1_ID, { name: "Acme" });
    expect(await thrownStatus(set(c.id, PNG, {}, nonAdmin))).toBe(401);
    expect(
      await thrownStatus(set(c.id, PNG, { "Sec-Fetch-Site": "cross-site" })),
    ).toBe(403);
    expect(
      await thrownStatus(set(c.id, PNG, { Origin: "https://evil.example" })),
    ).toBe(403);
    expect(await logoRow(c.id)).toEqual(NONE);
    expect(await keys()).toEqual([]);
  });

  it("deleting the client through the admin intent removes the logo object", async () => {
    const c = await createClient(e, TENANT_1_ID, {
      name: "Acme",
      slug: "acme",
    });
    await set(c.id, PNG);
    await expect(
      clientAction(
        post(c.id, { intent: "delete", slug: "acme" }),
        e,
        TENANT_1_ID,
        c.id,
      ),
    ).rejects.toMatchObject({ status: 303 });
    expect(await keys()).toEqual([]);
  });
});

describe("T6.61 table-coverage guard (clients columns)", () => {
  it("every clients column is known; the logo pointer columns are what deleteClient purges", async () => {
    const cols = (
      await env.DB.prepare(
        "SELECT name FROM pragma_table_info('clients')",
      ).all<{
        name: string;
      }>()
    ).results.map((c) => c.name);
    // A new column that points at stored data (R2 object, file) must be added
    // to deleteClient and to this list: a deleted client leaves nothing behind.
    expect(cols.sort()).toEqual(
      [
        "id",
        "slug",
        "name",
        "default_mode",
        "default_show_on_home",
        "page_enabled",
        "pin_hash",
        "pin_enc", // 0032: ciphertext in the row, nothing outside it to purge
        "pin_epoch",
        "logo_type",
        "logo_v",
        "created_at",
        "tenant_id", // T7.2a: an id, not client data (deleteClient deletes the row)
      ].sort(),
    );
  });
});

describe("T6.61 adversary fixes", () => {
  it("an oversized non-upload body is the generic invalid-request error, not the logo one", async () => {
    const c = await createClient(e, TENANT_1_ID, { name: "Acme" });
    const big = new Request(`${BASE}/admin/clients/${c.id}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "intent=pinRemove&x=" + "a".repeat(LOGO_MAX_BYTES * 2),
    });
    expect(await clientAction(big, e, TENANT_1_ID, c.id)).toMatchObject({
      ok: false,
      error: es["admin.msg.invalidRequest"],
    });
  });

  it("a failing object delete on replace is logged by name only and does not fail the upload", async () => {
    const c = await createClient(e, TENANT_1_ID, { name: "Acme" });
    await saveClientLogo(e, TENANT_1_ID, c.id, PNG);
    const logged: unknown[][] = [];
    const orig = console.error;
    console.error = (...a: unknown[]) => void logged.push(a);
    try {
      const failing = {
        ...e,
        CACHE: new Proxy(env.CACHE, {
          get(t, p) {
            if (p === "delete")
              return async () => {
                throw new Error("R2 secret detail");
              };
            const v = Reflect.get(t, p);
            return typeof v === "function" ? v.bind(t) : v;
          },
        }),
      } as Env;
      expect(
        await saveClientLogo(failing, TENANT_1_ID, c.id, JPEG),
      ).toMatchObject({
        ok: true,
      });
    } finally {
      console.error = orig;
    }
    expect(logged).toHaveLength(1);
    expect(JSON.stringify(logged)).not.toContain("secret");
  });
});
