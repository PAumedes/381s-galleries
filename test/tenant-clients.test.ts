import { env } from "cloudflare:workers";
import { RouterContextProvider } from "react-router";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { TENANT_1_ID } from "../app/lib/constants";
import {
  clientAction,
  clientEditData,
  clientsListData,
  createClientAction,
} from "../app/lib/server/admin-clients";
import {
  CLIENT_LOGO_R2_PREFIX,
  clientLogoKey,
  removeClientLogo,
  saveClientLogo,
  serveClientLogo,
} from "../app/lib/server/client-logo";
import {
  ClientError,
  assignAlbum,
  createClient,
  deleteClient,
  getClient,
  listClients,
  uniqueClientSlug,
  unassignAlbum,
  updateClient,
} from "../app/lib/server/clients";
import { tenantContext } from "../app/lib/server/context";
import {
  allSlugs,
  clientSlugs,
  slugInUseInTenant,
} from "../app/lib/server/slug-namespace";
import { wizardAction, wizardData } from "../app/lib/server/admin-wizard";
import adminClientsRoute from "../app/routes/admin.clients.tsx?raw";
import adminClientRoute from "../app/routes/admin.clients.$id.tsx?raw";
import wizardRoute from "../app/routes/admin.empezar.tsx?raw";
import { loader as logoLoader } from "../app/routes/brand.client-logo.$client";
import { clearCache } from "./support/cache";
import { migrateDb, resetTables } from "./support/d1";
import { JPEG, PNG, multipart } from "./logo-fixtures";

/**
 * T7.2c isolation: clients and slugs with TWO tenants, both seeded with a
 * client (same slug), a PIN, a logo object and an assigned gallery, so a write
 * that leaks into the other tenant is visible. Tenant B never reads, changes or
 * deletes tenant A's clients, logos or slugs, and an id of A used from B is a
 * missing id (same status and body).
 */
const T1 = TENANT_1_ID;
const T2 = "00000000-0000-4000-8000-000000000002";
const e = { ...env, DRIVE_MODE: "mock", ALLOW_DEV_ADMIN: "1" } as Env;
const BASE = "http://localhost";

const CA = "cccccccc-0000-4000-8000-00000000000a";
const CB = "cccccccc-0000-4000-8000-00000000000b";
const GA = "aaaaaaaa-0000-4000-8000-00000000000a"; // A, assigned to CA
const GB = "bbbbbbbb-0000-4000-8000-00000000000b"; // B, assigned to CB
const GA2 = "aaaaaaaa-0000-4000-8000-0000000000a2"; // A, unassigned
const GB2 = "bbbbbbbb-0000-4000-8000-0000000000b2"; // B, unassigned
const MISSING = "00000000-0000-4000-8000-0000000000ff";
const VA = "aaaaaaaaaaaaaaaa";
const VB = "bbbbbbbbbbbbbbbb";
/** The tenant-independent object name (what `clientLogoKey` returns). */
const nameOf = (c: string, v: string) => `${CLIENT_LOGO_R2_PREFIX}${c}-${v}`;
/** The R2 key: under the owning tenant's prefix (T7.3); CA is A's client, CB is B's. */
const keyOf = (c: string, v: string) =>
  `t/${c === CA ? T1 : T2}/${nameOf(c, v)}`;

const run = (sql: string, ...b: unknown[]) =>
  env.DB.prepare(sql)
    .bind(...b)
    .run();
const all = async (sql: string, ...b: unknown[]) =>
  (
    await env.DB.prepare(sql)
      .bind(...b)
      .all()
  ).results;

beforeAll(async () => {
  await migrateDb();
  // The T7.2z end state (see PLAN T7.2a): one settings / rate_limits key per tenant.
  await run(
    "INSERT OR IGNORE INTO tenants (id, subdomain, name, timezone, locale) VALUES (?1, 'dos', 'Dos', 'UTC', 'es')",
    T2,
  );
});

beforeEach(async () => {
  await resetTables("photos", "galleries", "clients", "settings");
  await clearCache();
  for (const [t, c, g, g2, v, f, data, type] of [
    [T1, CA, GA, GA2, VA, "folder-a", PNG, "image/png"],
    [T2, CB, GB, GB2, VB, "folder-b", JPEG, "image/jpeg"],
  ] as const) {
    await run(
      `INSERT INTO clients (id, slug, name, tenant_id, default_mode, default_show_on_home, pin_hash, pin_epoch, logo_type, logo_v)
       VALUES (?1, 'acme', 'Acme', ?2, 'delivery', 1, 'hash-' || ?2, 7, ?3, ?4)`,
      c,
      t,
      type,
      v,
    );
    await env.CACHE.put(keyOf(c, v), data, { customMetadata: { v } });
    await run(
      "INSERT INTO galleries (id, drive_folder_id, slug, title, status, mode, show_on_home, client_id, tenant_id) VALUES (?1, ?2, 'boda', 'Boda', 'published', 'proofing', 1, ?3, ?4)",
      g,
      f,
      c,
      t,
    );
    await run(
      "INSERT INTO galleries (id, drive_folder_id, slug, title, status, mode, tenant_id) VALUES (?1, ?2, ?3, 'Two', 'published', 'proofing', ?4)",
      g2,
      `${f}-2`,
      `solo-${t === T1 ? "a" : "b"}`,
      t,
    );
    await run(
      "INSERT INTO settings (tenant_id, key, value) VALUES (?1, 'drive_root_name', ?2)",
      t,
      `root-${t}`,
    );
  }
});

/** Everything of one tenant that this task may touch, plus its R2 objects. */
const snapshot = async (tenant: string, ...ids: string[]) =>
  JSON.stringify({
    clients: await all(
      "SELECT * FROM clients WHERE tenant_id = ?1 ORDER BY id",
      tenant,
    ),
    galleries: await all(
      "SELECT * FROM galleries WHERE tenant_id = ?1 ORDER BY id",
      tenant,
    ),
    settings: await all(
      "SELECT key, value FROM settings WHERE tenant_id = ?1 ORDER BY key",
      tenant,
    ),
    objects: await Promise.all(
      ids.map(async (k) => {
        const o = await env.CACHE.get(k);
        return o ? [k, o.size, o.customMetadata?.v] : [k, null];
      }),
    ),
  });
const snapA = () => snapshot(T1, keyOf(CA, VA));
const snapB = () => snapshot(T2, keyOf(CB, VB));
const r2Keys = async () =>
  (await env.CACHE.list({ prefix: "t/" })).objects.map((o) => o.key).sort();

async function rejection(p: Promise<unknown>) {
  try {
    await p;
  } catch (err) {
    if (err instanceof Response)
      return { status: err.status, body: await err.text() };
    throw err;
  }
  return null;
}

const post = (id: string, fields: Parameters<typeof multipart>[0]) =>
  multipart(fields, {}, `${BASE}/admin/clients/${id}`);
const act = (
  tenant: string,
  id: string,
  fields: Parameters<typeof multipart>[0],
) => clientAction(post(id, fields), e, tenant, id);
const file = (data: Uint8Array) => ({
  name: "logo.png",
  type: "image/png",
  data,
});

/** One valid form per intent (what the admin would send for a client). */
const forms = (): Record<string, Parameters<typeof multipart>[0]> => ({
  save: {
    intent: "save",
    name: "Hacked",
    slug: "hacked",
    defaultMode: "proofing",
    pageEnabled: "1",
  },
  applyDefaults: { intent: "applyDefaults", confirm: "1" },
  pinSet: { intent: "pinSet", pin: "abcdef123" },
  pinRemove: { intent: "pinRemove" },
  logoSet: { intent: "logoSet", file: file(PNG) },
  logoRemove: { intent: "logoRemove" },
  delete: { intent: "delete", slug: "acme" },
});

describe("T7.2c clientAction: another tenant's client is a missing client", () => {
  it("every intent as tenant B on tenant A's client is the same 404 as an unknown id and changes nothing", async () => {
    const missing = await rejection(act(T2, MISSING, { intent: "pinRemove" }));
    expect(missing).toEqual({ status: 404, body: "Not found" });
    const [a, b, keys] = [await snapA(), await snapB(), await r2Keys()];
    for (const [name, form] of Object.entries(forms())) {
      // The unknown id answers the same for the same form.
      expect(await rejection(act(T2, MISSING, form)), name).toEqual(missing);
      expect(await rejection(act(T2, CA, form)), name).toEqual(missing);
      expect(await snapA(), name).toBe(a);
      expect(await snapB(), name).toBe(b);
      expect(await r2Keys(), name).toEqual(keys);
    }
  });

  it("and the mirror image: A on B's client", async () => {
    const [a, b] = [await snapA(), await snapB()];
    for (const [name, form] of Object.entries(forms())) {
      expect((await rejection(act(T1, CB, form)))?.status, name).toBe(404);
      expect(await snapA(), name).toBe(a);
      expect(await snapB(), name).toBe(b);
    }
  });

  it("clientEditData: A's id from B is the 404 of a missing id; B's own page lists only B's albums", async () => {
    const edit = (t: string, id: string) =>
      clientEditData(new Request(`${BASE}/admin/clients/${id}`), e, t, id);
    expect(await rejection(edit(T2, CA))).toEqual(
      await rejection(edit(T2, MISSING)),
    );
    expect(await rejection(edit(T2, CA))).toEqual({
      status: 404,
      body: "Not found",
    });
    const own = await edit(T2, CB);
    expect(own.albums.map((a) => a.id)).toEqual([GB]);
    expect(own.client).toMatchObject({ id: CB, logoV: VB, hasPin: true });
  });

  it("clientsListData lists only the caller's clients with the caller's album counts", async () => {
    const list = (t: string) =>
      clientsListData(new Request(`${BASE}/admin/clients`), e, t);
    expect((await list(T2)).clients).toEqual([
      expect.objectContaining({ id: CB, slug: "acme", albumCount: 1 }),
    ]);
    expect((await list(T1)).clients).toEqual([
      expect.objectContaining({ id: CA, albumCount: 1 }),
    ]);
  });

  it("createClientAction creates in the caller's tenant only", async () => {
    const thrown = await createClientAction(
      multipart({ name: "Nuevo" }, {}, `${BASE}/admin/clients`),
      e,
      T2,
    ).catch((x) => x);
    expect((thrown as Response).status).toBe(303);
    const rows = await all("SELECT tenant_id FROM clients WHERE slug='nuevo'");
    expect(rows).toEqual([{ tenant_id: T2 }]);
  });

  it("the wizard's create client lands in the caller's tenant", async () => {
    const req = new Request(`${BASE}/admin/empezar`, {
      method: "POST",
      body: new URLSearchParams({ intent: "createClient", name: "Wiz" }),
    });
    const thrown = await wizardAction(req, e, T2).catch((x) => x);
    expect((thrown as Response).status).toBe(303);
    expect(await all("SELECT tenant_id FROM clients WHERE slug='wiz'")).toEqual(
      [{ tenant_id: T2 }],
    );
  });
});

describe("T7.2c wizard per tenant", () => {
  it("B's wizard sees nothing of A, and dismissing as B writes B's setting only", async () => {
    const d = await wizardData(new Request(`${BASE}/admin/empezar`), e, T2);
    expect(d.clients).toBe(1);
    expect(new Set(d.galleries.recent.map((g) => g.id))).toEqual(
      new Set([GB, GB2]),
    );
    expect(JSON.stringify(d)).not.toContain(GA);
    const a = await snapA();
    const thrown = await wizardAction(
      new Request(`${BASE}/admin/empezar`, {
        method: "POST",
        body: new URLSearchParams({ intent: "dismiss" }),
      }),
      e,
      T2,
    ).catch((x) => x);
    expect((thrown as Response).status).toBe(303);
    expect(
      await all(
        "SELECT tenant_id FROM settings WHERE key = 'wizard_dismissed'",
      ),
    ).toEqual([{ tenant_id: T2 }]);
    expect(await snapA()).toBe(a);
  });
});

describe("T7.2c clients.ts per tenant", () => {
  it("getClient / listClients see only the caller's tenant", async () => {
    expect(await getClient(e, T2, CA)).toBeNull();
    expect((await getClient(e, T2, CB))?.id).toBe(CB);
    expect((await listClients(e, T2)).map((c) => c.id)).toEqual([CB]);
    expect((await listClients(e, T1)).map((c) => [c.id, c.albumCount])).toEqual(
      [[CA, 1]],
    );
  });

  it("updateClient of A's id from B is notFound and changes nothing", async () => {
    const a = await snapA();
    await expect(
      updateClient(e, T2, CA, { name: "Nope", slug: "nope" }),
    ).rejects.toMatchObject({ code: "notFound" });
    expect(await snapA()).toBe(a);
  });

  it("the same slug in A and B is allowed; inside one tenant it is taken (clients and galleries share it)", async () => {
    // Both tenants already own the client "acme" and the gallery "boda".
    await expect(
      createClient(e, T2, { name: "Otro", slug: "acme" }),
    ).rejects.toMatchObject({ code: "slugTaken" });
    await expect(
      createClient(e, T2, { name: "Otro", slug: "BODA" }),
    ).rejects.toMatchObject({ code: "slugTaken" });
    // A slug that exists only in A (gallery "solo-a") is free in B.
    const c = await createClient(e, T2, { name: "Solo", slug: "solo-a" });
    expect(c.slug).toBe("solo-a");
    expect(
      await all("SELECT tenant_id FROM clients WHERE id=?1", c.id),
    ).toEqual([{ tenant_id: T2 }]);
    // ... and now it is taken in B, still free to a second client in neither.
    await expect(
      createClient(e, T2, { name: "Dos", slug: "solo-a" }),
    ).rejects.toMatchObject({ code: "slugTaken" });
    // A client slug free in A but taken in B is free in A (rename in A).
    const renamed = await updateClient(e, T1, CA, { slug: "solo-b" });
    expect(renamed.slug).toBe("solo-b");
  });

  it("renaming onto a slug only the other tenant uses is allowed; onto the tenant's own gallery slug is slugTaken", async () => {
    expect((await updateClient(e, T2, CB, { slug: "solo-a" })).slug).toBe(
      "solo-a",
    );
    await expect(
      updateClient(e, T2, CB, { slug: "solo-b" }),
    ).rejects.toMatchObject({ code: "slugTaken" });
  });

  it("reserved slugs still apply in every tenant", async () => {
    await expect(
      createClient(e, T2, { name: "x", slug: "admin" }),
    ).rejects.toMatchObject({ code: "invalidSlug" });
  });

  it("a generated slug only avoids the caller's tenant", async () => {
    expect(await uniqueClientSlug(e, T2, "Solo A")).toBe("solo-a");
    expect(await uniqueClientSlug(e, T2, "Solo B")).not.toBe("solo-b");
    expect(await uniqueClientSlug(e, T1, "Solo B")).toBe("solo-b");
    const c = await createClient(e, T2, { name: "Acme" });
    expect(c.slug).not.toBe("acme"); // B has "acme"
    const d = await createClient(e, T1, { name: "Otro Cliente" });
    expect(d.slug).toBe("otro-cliente");
  });

  it("a client slug that exists only in the other tenant is free (generated and checked)", async () => {
    await run(
      "INSERT INTO clients (id, slug, name, tenant_id) VALUES ('cccccccc-0000-4000-8000-0000000000a9', 'only-a-client', 'OA', ?1)",
      T1,
    );
    expect(await clientSlugs(e, T2)).toEqual(["acme"]);
    expect(await uniqueClientSlug(e, T2, "Only A Client")).toBe(
      "only-a-client",
    );
    expect(await uniqueClientSlug(e, T1, "Only A Client")).not.toBe(
      "only-a-client",
    );
    expect((await allSlugs(e, T2)).has("only-a-client")).toBe(false);
    expect(await slugInUseInTenant(e, T2, "only-a-client")).toBe(false);
    expect(await slugInUseInTenant(e, T1, "only-a-client")).toBe(true);
  });

  it("slug helpers are per tenant", async () => {
    expect(await clientSlugs(e, T1)).toEqual(["acme"]);
    expect([...(await allSlugs(e, T2))].sort()).toEqual([
      "acme",
      "boda",
      "solo-b",
    ]);
    expect([...(await allSlugs(e, T1))].sort()).toEqual([
      "acme",
      "boda",
      "solo-a",
    ]);
    expect(await slugInUseInTenant(e, T2, "solo-a")).toBe(false);
    expect(await slugInUseInTenant(e, T2, "SOLO-B")).toBe(true);
    expect(await slugInUseInTenant(e, T2, "acme", { clientId: CB })).toBe(
      false,
    );
    expect(await slugInUseInTenant(e, T2, "acme", { clientId: CA })).toBe(true);
  });

  it("deleteClient of B's client touches nothing of A", async () => {
    const a = await snapA();
    await deleteClient(e, T2, CB);
    expect(await snapA()).toBe(a);
    expect(await all("SELECT id FROM clients ORDER BY id")).toEqual([
      { id: CA },
    ]);
    // B's albums are kept and unassigned, B's logo object is gone, A's is not.
    expect(
      await all(
        "SELECT id, client_id FROM galleries WHERE tenant_id=?1 ORDER BY id",
        T2,
      ),
    ).toEqual([
      { id: GB, client_id: null },
      { id: GB2, client_id: null },
    ]);
    expect(await r2Keys()).toEqual([keyOf(CA, VA)]);
  });

  it("deleteClient of A's id from B is notFound: no row, gallery link, logo object or setting of A changes", async () => {
    const [a, b, keys] = [await snapA(), await snapB(), await r2Keys()];
    await expect(deleteClient(e, T2, CA)).rejects.toMatchObject({
      code: "notFound",
    });
    expect(await snapA()).toBe(a);
    expect(await snapB()).toBe(b);
    expect(await r2Keys()).toEqual(keys);
  });

  it("assignAlbum / unassignAlbum never cross tenants", async () => {
    const [a, b] = [await snapA(), await snapB()];
    // B's album to A's client, A's album to B's client, A's album by B.
    for (const [t, g, c] of [
      [T2, GB2, CA],
      [T1, GA2, CB],
      [T2, GA2, CB],
    ] as const)
      await expect(assignAlbum(e, t, g, c)).rejects.toMatchObject({
        code: "notFound",
      });
    await expect(unassignAlbum(e, T2, GA)).rejects.toMatchObject({
      code: "notFound",
    });
    expect(await snapA()).toBe(a);
    expect(await snapB()).toBe(b);
    await assignAlbum(e, T2, GB2, CB);
    expect(
      (await all("SELECT client_id FROM galleries WHERE id=?1", GB2))[0],
    ).toEqual({ client_id: CB });
    await unassignAlbum(e, T2, GB2);
    expect(await snapA()).toBe(a);
  });
});

describe("T7.2c save and delete intents act in the caller's tenant", () => {
  it("save as B on B's client renames only B's client", async () => {
    const a = await snapA();
    expect(
      await act(T2, CB, {
        intent: "save",
        name: "Nuevo",
        slug: "nuevo",
        defaultMode: "proofing",
        pageEnabled: "1",
      }),
    ).toMatchObject({ ok: true });
    expect(
      await all("SELECT id, slug, name FROM clients WHERE tenant_id=?1", T2),
    ).toEqual([{ id: CB, slug: "nuevo", name: "Nuevo" }]);
    expect(await snapA()).toBe(a);
  });

  it("delete as B on B's client deletes B's client, its logo object and nothing of A", async () => {
    const a = await snapA();
    const thrown = (await act(T2, CB, forms().delete!).catch(
      (x) => x,
    )) as Response;
    expect(thrown.status).toBe(303);
    expect(await all("SELECT id FROM clients")).toEqual([{ id: CA }]);
    expect(await r2Keys()).toEqual([keyOf(CA, VA)]);
    expect(await snapA()).toBe(a);
  });
});

describe("T7.2c routes pass the request's tenant (no hard-coded tenant)", () => {
  it.each([
    ["admin.clients", adminClientsRoute, 2],
    ["admin.clients.$id", adminClientRoute, 2],
    ["admin.empezar", wizardRoute, 1],
  ])("%s reads tenantContext", (_n, src, uses) => {
    expect(src.match(/context\.get\(tenantContext\)\.id/g)).toHaveLength(uses);
    expect(src.match(/context\.get\(tenantContext\)/g)).toHaveLength(2);
    expect(src).not.toContain("TENANT_1_ID");
  });
});

describe("T7.2c client PIN per tenant", () => {
  it("set and remove on B's client only change B (hash, epoch, album home flags)", async () => {
    const a = await snapA();
    expect(await act(T2, CB, forms().pinSet!)).toMatchObject({ ok: true });
    const set = (
      await all("SELECT pin_hash, pin_epoch FROM clients WHERE id=?1", CB)
    )[0] as {
      pin_hash: string;
      pin_epoch: number;
    };
    expect(set.pin_hash).not.toBe("hash-" + T2);
    expect(set.pin_epoch).toBe(8);
    expect(
      await all("SELECT id, show_on_home FROM galleries WHERE id=?1", GB),
    ).toEqual([{ id: GB, show_on_home: 0 }]);
    expect(await snapA()).toBe(a);
    expect(await act(T2, CB, forms().pinRemove!)).toMatchObject({ ok: true });
    expect(
      (await all("SELECT pin_hash, pin_epoch FROM clients WHERE id=?1", CB))[0],
    ).toEqual({ pin_hash: null, pin_epoch: 9 });
    expect(await snapA()).toBe(a);
  });
});

describe("T7.2c apply defaults per tenant", () => {
  it("only B's albums change and the count message is B's", async () => {
    const a = await snapA();
    const res = await act(T2, CB, forms().applyDefaults!);
    expect(res).toMatchObject({ ok: true });
    expect(JSON.stringify(res)).toMatch(/\b1\b/);
    expect(
      await all(
        "SELECT id, mode FROM galleries WHERE tenant_id=?1 ORDER BY id",
        T2,
      ),
    ).toEqual([
      { id: GB, mode: "delivery" },
      { id: GB2, mode: "proofing" },
    ]);
    expect(await snapA()).toBe(a);
  });
});

describe("T7.2c client logo per tenant", () => {
  it("upload / replace / remove on B's client only write B's key and row", async () => {
    const a = await snapA();
    expect(await act(T2, CB, forms().logoSet!)).toMatchObject({ ok: true });
    const row = (
      await all("SELECT logo_v, logo_type FROM clients WHERE id=?1", CB)
    )[0] as {
      logo_v: string;
      logo_type: string;
    };
    expect(row.logo_type).toBe("image/png");
    expect(row.logo_v).not.toBe(VB);
    // The key carries B's client id (globally unique) and the version; never A's.
    expect(await r2Keys()).toEqual(
      [keyOf(CA, VA), keyOf(CB, row.logo_v)].sort(),
    );
    expect(await snapA()).toBe(a);
    expect(await act(T2, CB, forms().logoRemove!)).toMatchObject({ ok: true });
    expect(await r2Keys()).toEqual([keyOf(CA, VA)]);
    expect(await snapA()).toBe(a);
  });

  it("the same slug in A and B gives different keys", async () => {
    const x = await getClient(e, T1, CA);
    const y = await getClient(e, T2, CB);
    expect(x!.slug).toBe(y!.slug);
    await saveClientLogo(e, T1, CA, PNG);
    await saveClientLogo(e, T2, CB, PNG);
    const [ka, kb] = [
      await clientLogoKey(e, T1, CA),
      await clientLogoKey(e, T2, CB),
    ];
    expect(ka).not.toBe(kb);
    expect(ka).toContain(CA);
    expect(kb).toContain(CB);
  });

  it("saveClientLogo / removeClientLogo / clientLogoKey on A's client from B", async () => {
    const [a, keys] = [await snapA(), await r2Keys()];
    await expect(saveClientLogo(e, T2, CA, PNG)).rejects.toBeInstanceOf(
      ClientError,
    );
    expect(await removeClientLogo(e, T2, CA)).toBe(false);
    expect(await clientLogoKey(e, T2, CA)).toBeNull();
    expect(await clientLogoKey(e, T1, CA)).toBe(nameOf(CA, VA));
    expect(await snapA()).toBe(a);
    expect(await r2Keys()).toEqual(keys);
  });

  /** Lets `wrap` see (and delay) the statement whose SQL starts with `prefix`. */
  const spied = (
    prefix: string,
    wrap: (real: D1PreparedStatement, binds: unknown[]) => unknown,
  ) =>
    ({
      ...env,
      DB: new Proxy(env.DB, {
        get(t, k) {
          const v = (t as never)[k] as (...a: unknown[]) => unknown;
          if (k !== "prepare") return typeof v === "function" ? v.bind(t) : v;
          return (sql: string) => {
            const real = v.call(t, sql) as D1PreparedStatement;
            return sql.startsWith(prefix)
              ? { bind: (...b: unknown[]) => wrap(real, b) }
              : real;
          };
        },
      }),
    }) as Env;

  it("a lost upload race in tenant B is a conflict, not a missing client", async () => {
    const racing = spied("UPDATE clients SET logo_type = ?1", (real, b) => ({
      run: async () => {
        // A competing upload commits first.
        await run(
          "UPDATE clients SET logo_v = 'competitor0000000' WHERE id = ?1",
          CB,
        );
        return real.bind(...b).run();
      },
    }));
    const keys = await r2Keys();
    expect(await saveClientLogo(racing, T2, CB, PNG)).toEqual({
      ok: false,
      error: "conflict",
    });
    expect(await r2Keys()).toEqual(keys);
  });

  // Defense in depth: even if the pointer read were fooled into returning A's
  // pointer (it cannot be: it names the tenant), the UPDATE names the tenant too.
  it("the logo UPDATEs name the tenant even when the pointer read is fooled", async () => {
    const fooled = spied("SELECT logo_type, logo_v FROM clients", () => ({
      first: async () => ({ logo_type: "image/png", logo_v: VA }),
    }));
    const row = () =>
      all("SELECT logo_type, logo_v FROM clients WHERE id = ?1", CA);
    const before = await row();
    await saveClientLogo(fooled, T2, CA, PNG);
    expect(await row()).toEqual(before);
    await removeClientLogo(fooled, T2, CA);
    expect(await row()).toEqual(before);
  });

  it("removeClientLogo as A keeps B's pointer and object", async () => {
    const b = await snapB();
    expect(await removeClientLogo(e, T1, CA)).toBe(true);
    expect(await snapB()).toBe(b);
    expect(await r2Keys()).toEqual([keyOf(CB, VB)]);
  });
});

describe("T7.2c serving the client logo per tenant", () => {
  const get = (tenant: string, slug: string, qs: string) =>
    serveClientLogo(
      new Request(`${BASE}/brand/client-logo/${slug}${qs}`),
      e,
      tenant,
      slug,
    );
  const via = (tenant: string, slug: string, qs: string) => {
    const ctx = new RouterContextProvider();
    ctx.set(tenantContext, { id: tenant } as never);
    return logoLoader({
      request: new Request(`${BASE}/brand/client-logo/${slug}${qs}`),
      params: { client: slug },
      context: ctx,
    } as never);
  };
  const shape = async (r: Response) => ({
    status: r.status,
    body: await r.clone().text(),
    headers: [...r.headers].sort(),
  });
  // A PIN would switch the route off: clear both so the logos are public.
  beforeEach(async () => {
    await run("UPDATE clients SET pin_hash = NULL");
  });

  it("each tenant serves its own logo for the same slug", async () => {
    const a = await get(T1, "acme", `?v=${VA}`);
    expect(a.status).toBe(200);
    expect(a.headers.get("Content-Type")).toBe("image/png");
    const b = await get(T2, "acme", `?v=${VB}`);
    expect(b.status).toBe(200);
    expect(b.headers.get("Content-Type")).toBe("image/jpeg");
    expect(new Uint8Array(await b.arrayBuffer())).toEqual(JPEG);
  });

  it("a token of A on B's host is a 404", async () => {
    expect((await get(T2, "acme", `?v=${VA}`)).status).toBe(404);
    expect((await get(T1, "acme", `?v=${VB}`)).status).toBe(404);
  });

  it("a slug that exists only in A, with A's valid token, on B's host is the uniform 404 of a missing slug", async () => {
    await run("UPDATE clients SET slug = 'only-a' WHERE id = ?1", CA);
    expect((await get(T1, "only-a", `?v=${VA}`)).status).toBe(200);
    const leak = await shape(await get(T2, "only-a", `?v=${VA}`));
    const missing = await shape(await get(T2, "nadie", `?v=${VA}`));
    expect(leak).toEqual(missing);
    expect(leak.status).toBe(404);
    // Same through the route, which takes the tenant from the request context.
    expect(await shape(await via(T2, "only-a", `?v=${VA}`))).toEqual(missing);
    expect((await via(T1, "only-a", `?v=${VA}`)).status).toBe(200);
  });

  it("the route resolves the tenant from the request context", async () => {
    expect((await via(T1, "acme", `?v=${VA}`)).status).toBe(200);
    expect((await via(T2, "acme", `?v=${VA}`)).status).toBe(404);
    expect((await via(T2, "acme", `?v=${VB}`)).status).toBe(200);
  });
});

/**
 * Defense in depth: the triggers of migration 0029 make "a gallery of A points
 * at a client of B" impossible. If that state ever existed (a trigger dropped by
 * a bad migration), B's statements must still not touch A's gallery: so the
 * triggers are removed here to build that state.
 */
describe("T7.2c galleries.client_id across tenants (triggers removed on purpose)", () => {
  let triggers: string[] = [];
  beforeAll(async () => {
    triggers = (
      await all(
        "SELECT sql FROM sqlite_master WHERE type='trigger' AND name LIKE 'galleries_client_tenant_%'",
      )
    ).map((r) => (r as { sql: string }).sql);
    expect(triggers).toHaveLength(2);
    await run("DROP TRIGGER galleries_client_tenant_insert");
    await run("DROP TRIGGER galleries_client_tenant_update");
  });
  afterAll(async () => {
    for (const sql of triggers) await env.DB.prepare(sql).run();
  });
  beforeEach(async () => {
    await run(
      "UPDATE galleries SET client_id = ?1, show_on_home = 1, mode = 'proofing' WHERE id = ?2",
      CB,
      GA2,
    );
  });

  it("the no-preview warning counts only B's albums", async () => {
    await run("UPDATE clients SET default_mode = 'proofing' WHERE id = ?1", CB);
    const applied = await act(T2, CB, forms().applyDefaults!);
    // B's album GB (proofing, no preview photo) is the only one: A's GA2 is not counted.
    expect(JSON.stringify(applied)).toMatch(/\b1\b/);
    expect(JSON.stringify(applied)).not.toMatch(/\b2\b/);
  });

  it("B's edit page, list count, PIN set and apply-defaults ignore A's gallery", async () => {
    const own = await clientEditData(
      new Request(`${BASE}/admin/clients/${CB}`),
      e,
      T2,
      CB,
    );
    expect(own.albums.map((x) => x.id)).toEqual([GB]);
    expect((await listClients(e, T2))[0]!.albumCount).toBe(1);
    const before = JSON.stringify(
      await all("SELECT * FROM galleries WHERE id=?1", GA2),
    );
    const applied = await act(T2, CB, forms().applyDefaults!);
    expect(JSON.stringify(applied)).not.toMatch(/\b2\b/);
    await act(T2, CB, forms().pinSet!);
    expect(
      JSON.stringify(await all("SELECT * FROM galleries WHERE id=?1", GA2)),
    ).toBe(before);
  });
});
