import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  countGalleries,
  galleryAction,
  listGalleries,
  loadGalleryEdit,
  photoSetVersion,
} from "../app/lib/server/admin-galleries";
import { approvalsSummary } from "../app/lib/server/admin-galleries/approvals-summary";
import { listClientChoices } from "../app/lib/server/admin-galleries/client-choices";
import { countGalleryTotals } from "../app/lib/server/admin-galleries/list";
import { slugTaken } from "../app/lib/server/admin-galleries/actions/details";
import { TENANT_1_ID } from "../app/lib/constants";
import { adminIndexData } from "../app/routes/admin._index";
import { editData } from "../app/routes/admin.g.$id";
import { saveCover } from "../app/lib/server/admin-galleries/actions/cover";
import { saveDesign } from "../app/lib/server/admin-galleries/actions/design";
import { saveDetails } from "../app/lib/server/admin-galleries/actions/details";
import { saveFlags } from "../app/lib/server/admin-galleries/actions/flags";
import { saveFocus } from "../app/lib/server/admin-galleries/actions/focus";
import { saveHome } from "../app/lib/server/admin-galleries/actions/home";
import { savePin } from "../app/lib/server/admin-galleries/actions/pin";
import { reorder } from "../app/lib/server/admin-galleries/actions/reorder";
import { saveSlideshow } from "../app/lib/server/admin-galleries/actions/slideshow";
import { changeStatus } from "../app/lib/server/admin-galleries/actions/status";
import { saveVersioning } from "../app/lib/server/admin-galleries/actions/versioning";
import {
  isAssignedTo,
  planClientChange,
} from "../app/lib/server/admin-galleries/actions/client-assignment";
import { migrateDb, resetTables } from "./support/d1";

/**
 * T7.2b isolation: two tenants side by side. Tenant B must never read, change
 * or delete tenant A's galleries (by id, slug or client), and every admin
 * action, list, count and summary only sees the caller's tenant.
 */
const T1 = TENANT_1_ID;
const T2 = "00000000-0000-4000-8000-000000000002";
const e = { ...env, DRIVE_MODE: "mock", ALLOW_DEV_ADMIN: "1" } as Env;

// Tenant 1 (A) and tenant 2 (B) both own a gallery slugged "boda" and a client "acme".
const GA = "aaaaaaaa-0000-4000-8000-00000000000a";
const GB = "bbbbbbbb-0000-4000-8000-00000000000b";
const CA = "cccccccc-0000-4000-8000-00000000000a";
const CB = "cccccccc-0000-4000-8000-00000000000b";
const PA = ["pa1", "pa2"];
const PB = ["pb1", "pb2"];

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
  // The T7.2z end state: until then a second tenant cannot own the same
  // settings key (the warm_stamp trigger writes one per tenant), see PLAN T7.2a.
  await run("DROP INDEX IF EXISTS settings_key_idx");
  await run("DROP INDEX IF EXISTS rate_limits_key_idx");
  await run(
    "INSERT OR IGNORE INTO tenants (id, subdomain, name, timezone, locale) VALUES (?1, 'dos', 'Dos', 'UTC', 'es')",
    T2,
  );
});

beforeEach(async () => {
  await resetTables(
    "photo_approvals",
    "visitors",
    "photo_versions",
    "delivery_rounds",
    "downloads",
    "gallery_views",
    "photos",
    "galleries",
    "clients",
    "ignored_folders",
    "settings",
  );
  for (const [t, c, g, ps, folder] of [
    [T1, CA, GA, PA, "folder-a"],
    [T2, CB, GB, PB, "folder-b"],
  ] as const) {
    await run(
      "INSERT INTO clients (id, slug, name, tenant_id) VALUES (?1, 'acme', 'Acme', ?2)",
      c,
      t,
    );
    await run(
      "INSERT INTO galleries (id, drive_folder_id, slug, title, status, tenant_id) VALUES (?1, ?2, 'boda', 'Boda', 'published', ?3)",
      g,
      folder,
      t,
    );
    for (const [i, p] of ps.entries())
      await run(
        "INSERT INTO photos (id, gallery_id, set_name, base_name, drive_highres_id, sort, tenant_id) VALUES (?1, ?2, 'Set', ?1, 'hr-' || ?1, ?3, ?4)",
        p,
        g,
        i,
        t,
      );
  }
  // Tenant A has a cover and a PIN, so a write that leaks into it (clearing the
  // cover, removing the PIN) changes something the snapshots can see.
  await run(
    "UPDATE galleries SET pin_hash = 'hash', cover_photo_id = ?1 WHERE id = ?2",
    PA[0],
    GA,
  );
});

const req = (id: string, fields: Record<string, string>) =>
  new Request(`http://localhost/admin/g/${id}`, {
    method: "POST",
    body: new URLSearchParams(fields),
  });
const act = (tenant: string, id: string, fields: Record<string, string>) =>
  galleryAction(req(id, fields), e, tenant, id);

/** Everything tenant data lives in, for before/after comparisons. */
const snapshot = async (tenant: string) =>
  JSON.stringify({
    galleries: await all(
      "SELECT * FROM galleries WHERE tenant_id = ?1 ORDER BY id",
      tenant,
    ),
    photos: await all(
      "SELECT * FROM photos WHERE tenant_id = ?1 ORDER BY id",
      tenant,
    ),
    clients: await all(
      "SELECT * FROM clients WHERE tenant_id = ?1 ORDER BY id",
      tenant,
    ),
    settings: await all(
      "SELECT key, value FROM settings WHERE tenant_id = ?1 ORDER BY key",
      tenant,
    ),
    ignored: await all(
      "SELECT * FROM ignored_folders WHERE tenant_id = ?1",
      tenant,
    ),
  });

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

const order = async (ids: string[]) => ({
  order: JSON.stringify({ Set: [...ids].reverse() }),
  version: await photoSetVersion(ids),
});

/** One valid form per intent (what the admin would send for gallery GA). */
async function forms(): Promise<Record<string, Record<string, string>>> {
  return {
    details: { intent: "details", title: "Hacked", slug: "hacked" },
    design: { intent: "design", palette: "oscuro" },
    flags: { intent: "flags", mode: "proofing", requireEmail: "1" },
    home: { intent: "home", showOnHome: "1" },
    slideshow: { intent: "slideshow", slideshow: "1" },
    versioning: { intent: "versioning", versioning: "1" },
    status: { intent: "status", to: "draft" },
    pin: { intent: "pin", mode: "set", pin: "abcdef123" },
    cover: { intent: "cover", photoId: PA[1]! },
    focus: { intent: "focus", focusX: "10", focusY: "20" },
    reorder: { intent: "reorder", ...(await order(PA)) },
    delete: { intent: "delete", slug: "boda" },
  };
}

describe("T7.2b galleryAction: another tenant's gallery is a missing gallery", () => {
  it("every intent as tenant B on tenant A's gallery is the same 404 as an unknown id and changes nothing", async () => {
    const missing = await rejection(
      act(T2, "00000000-0000-4000-8000-0000000000ff", { intent: "design" }),
    );
    expect(missing).toEqual({ status: 404, body: "Not found" });
    const beforeA = await snapshot(T1);
    for (const [name, form] of Object.entries(await forms())) {
      expect(await rejection(act(T2, GA, form)), name).toEqual(missing);
      expect(await snapshot(T1), name).toBe(beforeA);
    }
  });

  it("the same holds in the other direction (A on B)", async () => {
    const beforeB = await snapshot(T2);
    for (const [name, form] of Object.entries(await forms()))
      expect(await rejection(act(T1, GB, form)), name).toEqual({
        status: 404,
        body: "Not found",
      });
    expect(await snapshot(T2)).toBe(beforeB);
  });

  it("each intent as the owner works and touches only the owner's tenant", async () => {
    // Tenant 2 has its own drive_changes_token: the versioning intent of
    // tenant 1 (which clears ITS token) must leave it alone.
    await run(
      "INSERT INTO settings (tenant_id, key, value) VALUES (?1, 'drive_changes_token', 'tok-2')",
      T2,
    );
    const beforeB = await snapshot(T2);
    const f = await forms();
    for (const name of Object.keys(f)) {
      if (name === "delete") continue;
      const body =
        name === "status"
          ? f[name]!
          : name === "home"
            ? { intent: "home", showOnHome: "0" }
            : f[name]!;
      const res = (await act(T1, GA, body)) as { ok: boolean; error?: string };
      expect(res, name).toMatchObject({ ok: true });
    }
    const g = (
      await all(
        "SELECT title, slug, palette, mode, require_email, slideshow, versioning, status, pin_hash, cover_photo_id, cover_focus_x FROM galleries WHERE id = ?1",
        GA,
      )
    )[0]!;
    expect(g).toMatchObject({
      title: "Hacked",
      slug: "hacked",
      palette: "oscuro",
      mode: "proofing",
      require_email: 1,
      slideshow: 1,
      versioning: 1,
      status: "draft",
    });
    expect(g.pin_hash).not.toBeNull();
    expect(
      (
        await all(
          "SELECT id FROM photos WHERE gallery_id = ?1 ORDER BY sort",
          GA,
        )
      ).map((r) => r.id),
    ).toEqual([...PA].reverse());
    expect(await snapshot(T2)).toBe(beforeB);
  });

  it("the versioning intent clears the changes token of its own tenant only", async () => {
    await run(
      "INSERT INTO settings (tenant_id, key, value) VALUES (?1, 'drive_changes_token', 'tok-2')",
      T2,
    );
    await act(T1, GA, { intent: "versioning", versioning: "1" });
    expect(
      await all(
        "SELECT tenant_id FROM settings WHERE key = 'drive_changes_token'",
      ),
    ).toEqual([{ tenant_id: T2 }]);
    // And tenant 2's own switch clears tenant 2's token.
    await act(T2, GB, { intent: "versioning", versioning: "1" });
    expect(
      await all(
        "SELECT tenant_id FROM settings WHERE key = 'drive_changes_token'",
      ),
    ).toEqual([]);
  });

  it("cover and focus take photos of the gallery's own tenant only", async () => {
    // A photo of B's gallery cannot be the cover of A's gallery.
    const res = await act(T1, GA, { intent: "cover", photoId: PB[0]! });
    expect(res).toMatchObject({ ok: false });
    expect(
      (await all("SELECT cover_photo_id FROM galleries WHERE id = ?1", GA))[0],
    ).toEqual({ cover_photo_id: PA[0] }); // unchanged: the seeded cover
  });
});

describe("T7.2b slugs and clients per tenant", () => {
  it("the same gallery slug and client slug exist in both tenants", async () => {
    const res = await act(T2, GB, {
      intent: "details",
      title: "Boda dos",
      slug: "boda",
    });
    expect(res).toMatchObject({ ok: true });
    expect(await slugTaken(e, T2, "acme", "other")).toBe(true); // B's own client
    expect(await slugTaken(e, T1, "boda", GB)).toBe(true); // A's gallery, not B's
    expect(await slugTaken(e, T2, "boda", GB)).toBe(false); // own gallery
  });

  it("a slug used only by the other tenant is free (gallery and client slugs)", async () => {
    await run("UPDATE galleries SET slug = 'solo-a' WHERE id = ?1", GA);
    await run("UPDATE clients SET slug = 'cliente-a' WHERE id = ?1", CA);
    expect(await slugTaken(e, T2, "solo-a", GB)).toBe(false);
    expect(await slugTaken(e, T2, "cliente-a", GB)).toBe(false);
    expect(await slugTaken(e, T1, "solo-a", "x")).toBe(true);
    const res = await act(T2, GB, {
      intent: "details",
      title: "B",
      slug: "solo-a",
    });
    expect(res).toMatchObject({ ok: true });
    expect(
      (await all("SELECT slug FROM galleries WHERE id = ?1", GB))[0],
    ).toEqual({ slug: "solo-a" });
    const own = await act(T2, GB, {
      intent: "details",
      title: "B",
      slug: "cliente-a",
    });
    expect(own).toMatchObject({ ok: true });
  });

  it("a client of another tenant cannot be assigned: the same answer as an unknown client", async () => {
    const unknown = (await act(T2, GB, {
      intent: "details",
      title: "B",
      slug: "boda",
      clientId: "dddddddd-0000-4000-8000-0000000000ee",
    })) as { fieldErrors?: Record<string, string> };
    const foreign = (await act(T2, GB, {
      intent: "details",
      title: "B",
      slug: "boda",
      clientId: CA,
    })) as { fieldErrors?: Record<string, string> };
    expect(unknown.fieldErrors?.clientId).toBeTruthy();
    expect(foreign).toEqual(unknown);
    expect(
      (await all("SELECT client_id FROM galleries WHERE id = ?1", GB))[0],
    ).toEqual({ client_id: null });
  });

  it("a client of the same tenant is assigned", async () => {
    const res = await act(T2, GB, {
      intent: "details",
      title: "B",
      slug: "boda",
      clientId: CB,
    });
    expect(res).toMatchObject({ ok: true });
    expect(
      (await all("SELECT client_id FROM galleries WHERE id = ?1", GB))[0],
    ).toEqual({ client_id: CB });
  });
});

describe("T7.2b reads only list the caller's tenant", () => {
  it("loadGalleryEdit: null for another tenant's id, own data for the owner", async () => {
    expect(await loadGalleryEdit(e, T2, GA)).toBeNull();
    expect(await loadGalleryEdit(e, T1, GB)).toBeNull();
    const a = await loadGalleryEdit(e, T1, GA);
    expect(a?.gallery.id).toBe(GA);
    expect(a?.photos.map((p) => p.id).sort()).toEqual(PA);
    expect(a?.clients.map((c) => c.id)).toEqual([CA]);
  });

  it("editData answers 404 for another tenant's gallery", async () => {
    const res = await rejection(
      editData(new Request("http://localhost/admin/g/x"), e, GA, T2),
    );
    expect(res).toEqual({ status: 404, body: "Not found" });
  });

  it("listGalleries, countGalleries, countGalleryTotals see one tenant", async () => {
    await run(
      "INSERT INTO galleries (id, drive_folder_id, slug, title, status, tenant_id) VALUES ('g-a2', 'folder-a2', 'otra', 'Otra', 'draft', ?1)",
      T1,
    );
    expect(
      (await listGalleries(e, T1, "todas")).map((g) => g.id).sort(),
    ).toEqual([GA, "g-a2"].sort());
    expect((await listGalleries(e, T2, "todas")).map((g) => g.id)).toEqual([
      GB,
    ]);
    expect(await countGalleries(e, T1)).toBe(2);
    expect(await countGalleries(e, T2)).toBe(1);
    expect(await countGalleryTotals(e, T1)).toEqual({ all: 2, active: 2 });
    expect(await countGalleryTotals(e, T2)).toEqual({ all: 1, active: 1 });
  });

  it("listGalleries filters by client and search inside the tenant", async () => {
    await run("UPDATE galleries SET client_id = ?1 WHERE id = ?2", CA, GA);
    expect(
      (await listGalleries(e, T1, "todas", "", CA)).map((g) => g.id),
    ).toEqual([GA]);
    expect(await listGalleries(e, T2, "todas", "", CA)).toEqual([]);
    expect(
      (await listGalleries(e, T2, "todas", "boda")).map((g) => g.id),
    ).toEqual([GB]);
  });

  it("list counts (photos, views, downloads) and the deleting flag use the gallery's tenant", async () => {
    // Stats rows written under the OTHER tenant for A's gallery id are not A's.
    await run(
      "INSERT INTO gallery_views (gallery_id, ip_hash, tenant_id) VALUES (?1, 'h1', ?2), (?1, 'h2', ?3)",
      GA,
      T1,
      T2,
    );
    await run(
      "INSERT INTO downloads (id, gallery_id, photo_id, variant, kind, tenant_id) VALUES ('d1', ?1, 'pa1', 'web', 'single', ?2), ('d2', ?1, 'pa1', 'web', 'single', ?3)",
      GA,
      T1,
      T2,
    );
    // A tombstone of tenant 2 for tenant 1's folder id is not A's deletion.
    await run(
      "INSERT INTO ignored_folders (drive_folder_id, tenant_id) VALUES ('folder-a', ?1)",
      T2,
    );
    const [a] = await listGalleries(e, T1, "todas");
    expect(a).toMatchObject({
      id: GA,
      photoCount: 2,
      views: 1,
      downloads: 1,
      deleting: false,
    });
    await run(
      "INSERT INTO ignored_folders (drive_folder_id, tenant_id) VALUES ('folder-a', ?1)",
      T1,
    );
    expect((await listGalleries(e, T1, "todas"))[0]!.deleting).toBe(true);
  });

  it("listClientChoices only offers the tenant's clients, even for a foreign keepId", async () => {
    expect((await listClientChoices(e, T1)).map((c) => c.id)).toEqual([CA]);
    expect((await listClientChoices(e, T2)).map((c) => c.id)).toEqual([CB]);
    expect((await listClientChoices(e, T2, CA)).map((c) => c.id)).toEqual([CB]);
  });

  it("adminIndexData lists the caller's tenant only", async () => {
    const d = await adminIndexData(
      new Request("http://localhost/admin"),
      e,
      T2,
    );
    expect(d.galleries.map((g) => g.id)).toEqual([GB]);
    expect(d.clients.map((c) => c.id)).toEqual([CB]);
    expect(d.total).toBe(1);
  });

  it("approvalsSummary counts the caller's tenant only", async () => {
    await run(
      "INSERT INTO visitors (id, gallery_id, email, tenant_id) VALUES ('v1', ?1, 'a@x.co', ?2)",
      GA,
      T1,
    );
    await run(
      "INSERT INTO photo_versions (photo_id, gallery_id, version, drive_highres_id, tenant_id) VALUES ('pa1', ?1, 1, 'hi', ?2)",
      GA,
      T1,
    );
    await run(
      "INSERT INTO photo_approvals (gallery_id, photo_id, version, visitor_id, tenant_id) VALUES (?1, 'pa1', 1, 'v1', ?2)",
      GA,
      T1,
    );
    const shown = new Map([["pa1", 1]]);
    expect(await approvalsSummary(e, T1, GA, shown)).toEqual({
      approved: 1,
      total: 1,
      pending: 0,
    });
    expect(await approvalsSummary(e, T2, GA, shown)).toEqual({
      approved: 0,
      total: 1,
      pending: 1,
    });
  });
});

describe("T7.2b every statement filters the tenant (intents called with the wrong tenant)", () => {
  // galleryAction already answers 404; these call the intents directly with a
  // gallery row of tenant A and tenant B's id, as a bug in a caller would.
  const t = ((k: string) => k) as never;
  const gRow = async () => {
    const { getDb, schema } = await import("../app/db");
    const { eq } = await import("drizzle-orm");
    return (
      await getDb(env)
        .select()
        .from(schema.galleries)
        .where(eq(schema.galleries.id, GA))
    )[0]!;
  };
  const fd = (f: Record<string, string>) => {
    const d = new FormData();
    for (const [k, v] of Object.entries(f)) d.set(k, v);
    return d;
  };

  it("no intent writes tenant A's rows for tenant B", async () => {
    await run(
      "INSERT INTO settings (tenant_id, key, value) VALUES (?1, 'drive_changes_token', 'tok-1')",
      T1,
    );
    const g = await gRow();
    const before = await snapshot(T1);
    const o = await order(PA);
    await saveDetails(e, T2, g, fd({ title: "X", slug: "x" }), t);
    await saveDesign(e, T2, g, fd({ palette: "oscuro" }), t);
    await saveFlags(e, T2, g, fd({ mode: "proofing", requireEmail: "1" }), t);
    await saveSlideshow(e, T2, g, fd({ slideshow: "1" }), t);
    await saveVersioning(e, T2, g, fd({ versioning: "1" }), t);
    // Each write first, then the intent that would undo it (nothing masks).
    await savePin(e, T2, g, fd({ mode: "remove" }), t);
    await savePin(e, T2, g, fd({ mode: "set", pin: "abcdef123" }), t);
    await saveCover(e, T2, g, fd({ photoId: "" }), t);
    await saveCover(e, T2, g, fd({ photoId: PA[1]! }), t);
    await saveFocus(e, T2, g, fd({ focusX: "1", focusY: "2" }), t);
    await reorder(e, T2, g, fd(o), t);
    await changeStatus(e, T2, g, "draft", t);
    await saveHome(e, T2, g, fd({ showOnHome: "1" }), t);
    expect(await snapshot(T1)).toBe(before);
  });

  it("the same calls with the right tenant do write (the filters match, not block)", async () => {
    const g = await gRow();
    await saveDesign(e, T1, g, fd({ palette: "oscuro" }), t);
    await saveFocus(e, T1, g, fd({ focusX: "1", focusY: "2" }), t);
    await changeStatus(e, T1, g, "draft", t);
    expect(
      (
        await all(
          "SELECT palette, cover_focus_x, status FROM galleries WHERE id = ?1",
          GA,
        )
      )[0],
    ).toEqual({ palette: "oscuro", cover_focus_x: 1, status: "draft" });
  });

  it("a cover must be a photo of the caller's tenant", async () => {
    const g = await gRow();
    const r = await saveCover(e, T2, g, fd({ photoId: PA[0]! }), t);
    expect(r).toMatchObject({ ok: false });
  });

  it("planClientChange / isAssignedTo only see the tenant's clients", async () => {
    await run("UPDATE galleries SET client_id = ?1 WHERE id = ?2", CA, GA);
    const g = await gRow();
    expect(await isAssignedTo(e, T1, GA, CA)).toBe(true);
    expect(await isAssignedTo(e, T2, GA, CA)).toBe(false);
    const other = fd({ clientId: CB });
    expect(
      (await planClientChange(e, T1, g, other, t, null)).error,
    ).toBeTruthy();
    expect(
      (await planClientChange(e, T2, g, other, t, null)).error,
    ).toBeUndefined();
  });
});
