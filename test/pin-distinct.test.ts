import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb, schema } from "../app/db";
import { TENANT_1_ID } from "../app/lib/constants";
import { clientAction } from "../app/lib/server/admin-clients";
import { galleryAction } from "../app/lib/server/admin-galleries";
import { pinColumns } from "../app/lib/server/pin-columns";
import { migrateDb, resetTables } from "./support/d1";
import { addTenant, TB } from "./support/tenant-seed";

// Either PIN unlocks, so an album PIN equal to its client's PIN would be the
// client's master key: the admin refuses to create that pair.
const e = { ...env, DRIVE_MODE: "mock", ALLOW_DEV_ADMIN: "1" } as Env;
const db = getDb(env);
const CA = "cccccccc-0000-0000-0000-0000000000d1";
const CB = "cccccccc-0000-0000-0000-0000000000d2";
const SHARED = "shared-pin-1";

beforeAll(migrateDb);
beforeEach(() => resetTables("photos", "galleries", "clients"));

/** PIN columns as the admin writes them; `copy: false` = a PIN from before the readable copy. */
async function columns(
  table: "galleries" | "clients",
  rowId: string,
  pin: string | null,
  copy: boolean,
) {
  if (!pin) return { pinHash: null, pinEnc: null };
  const made = await pinColumns(
    e,
    { tenantId: TENANT_1_ID, table, rowId },
    pin,
  );
  return copy ? made : { ...made, pinEnc: null };
}
async function addClient(id: string, pin: string | null, { copy = true } = {}) {
  await db.insert(schema.clients).values({
    tenantId: TENANT_1_ID,
    id,
    slug: `client-${id.slice(-2)}`,
    name: id,
    ...(await columns("clients", id, pin, copy)),
  });
}
async function addAlbum(
  slug: string,
  clientId: string | null,
  pin: string | null,
  { copy = true } = {},
) {
  const id = `g-${slug}`;
  await db.insert(schema.galleries).values({
    tenantId: TENANT_1_ID,
    id,
    driveFolderId: `drive-${slug}`,
    slug,
    title: `Title ${slug}`,
    status: "published",
    clientId,
    ...(await columns("galleries", id, pin, copy)),
  });
}
const request = (body: Record<string, string>, lang: string) =>
  new Request(`http://localhost/admin/x?lang=${lang}`, {
    method: "POST",
    headers: { cookie: `admin_lang=${lang}` },
    body: new URLSearchParams(body),
  });
const albumPin = (slug: string, pin: string, lang = "es") =>
  galleryAction(
    request({ intent: "pin", mode: "set", pin }, lang),
    e,
    TENANT_1_ID,
    `g-${slug}`,
  );
const clientPin = (pin: string, lang = "es") =>
  clientAction(request({ intent: "pinSet", pin }, lang), e, TENANT_1_ID, CA);
const move = (slug: string, clientId: string, lang = "es") =>
  galleryAction(
    request(
      {
        intent: "details",
        title: `Title ${slug}`,
        slug,
        eventDate: "",
        expiresDate: "",
        expiresTime: "",
        clientId,
      },
      lang,
    ),
    e,
    TENANT_1_ID,
    `g-${slug}`,
  );
const albumRow = async (slug: string) =>
  (
    await db
      .select()
      .from(schema.galleries)
      .where(eq(schema.galleries.slug, slug))
  )[0]!;
const clientHash = async () =>
  (await db.select().from(schema.clients).where(eq(schema.clients.id, CA)))[0]!
    .pinHash;
async function derivations<T>(run: () => Promise<T>) {
  const spy = vi.spyOn(crypto.subtle, "deriveBits");
  const result = await run();
  // PBKDF2 only: opening a readable copy derives its AES key (HKDF) too.
  const n = spy.mock.calls.filter(
    ([algorithm]) => (algorithm as { name: string }).name === "PBKDF2",
  ).length;
  spy.mockRestore();
  return { result, n };
}

describe("saving an album PIN", () => {
  it.each([
    ["es", /PIN del cliente/],
    ["en", /client's PIN/],
  ])("refuses its client's PIN (%s), with no PBKDF2", async (lang, text) => {
    await addClient(CA, SHARED);
    await addAlbum("vip", CA, null);
    const { result, n } = await derivations(() =>
      albumPin("vip", SHARED, lang),
    );
    expect(result.ok).toBe(false);
    expect(result.fieldErrors?.pin).toMatch(text);
    expect((await albumRow("vip")).pinHash).toBeNull();
    expect(n).toBe(0);
  });

  it("refuses it too when the client's PIN has no readable copy (one verification)", async () => {
    await addClient(CA, SHARED, { copy: false });
    await addAlbum("vip", CA, null);
    const { result, n } = await derivations(() => albumPin("vip", SHARED));
    expect(result.ok).toBe(false);
    expect(n).toBe(1);
  });

  it("accepts a different PIN, the client's PIN of another client, and any PIN without a client PIN", async () => {
    await addClient(CA, SHARED);
    await addClient(CB, null);
    await addAlbum("vip", CA, null);
    await addAlbum("free", CB, null);
    await addAlbum("solo", null, null);
    expect((await albumPin("vip", "another-pin")).ok).toBe(true);
    expect((await albumPin("free", SHARED)).ok).toBe(true);
    expect((await albumPin("solo", SHARED)).ok).toBe(true);
  });
});

describe("saving a client PIN", () => {
  it.each([
    ["es", /Title vip/],
    ["en", /Title vip/],
  ])(
    "refuses a PIN one of its albums has, naming it (%s), with no PBKDF2",
    async (lang, text) => {
      await addClient(CA, null);
      await addAlbum("other", CA, "another-pin");
      await addAlbum("vip", CA, SHARED);
      const { result, n } = await derivations(() => clientPin(SHARED, lang));
      expect(result.ok).toBe(false);
      expect(
        (result as { fieldErrors?: { pin?: string } }).fieldErrors?.pin,
      ).toMatch(text);
      expect(await clientHash()).toBeNull();
      expect(n).toBe(0);
    },
  );

  it("accepts a PIN only another client's album has", async () => {
    await addClient(CA, null);
    await addClient(CB, null);
    await addAlbum("vip", CB, SHARED);
    expect((await clientPin(SHARED)).ok).toBe(true);
  });

  it("cannot check an album PIN without a readable copy: saved, and no PBKDF2 per album", async () => {
    await addClient(CA, null);
    await addAlbum("old1", CA, SHARED, { copy: false });
    await addAlbum("old2", CA, SHARED, { copy: false });
    const { result, n } = await derivations(() => clientPin(SHARED));
    expect(result.ok).toBe(true);
    expect(n).toBe(1); // hashing the new PIN only
  });
});

describe("moving an album to a client with the same PIN", () => {
  it.each([
    ["es", /mismo PIN/],
    ["en", /same PIN/],
  ])("is refused (%s) and nothing is saved", async (lang, text) => {
    await addClient(CA, SHARED);
    await addAlbum("vip", null, SHARED);
    const { result, n } = await derivations(() => move("vip", CA, lang));
    expect(result.ok).toBe(false);
    expect(result.fieldErrors?.clientId).toMatch(text);
    expect((await albumRow("vip")).clientId).toBeNull();
    expect(n).toBe(0);
  });

  it.each([
    ["the album's", { album: false, client: true }],
    ["the client's", { album: true, client: false }],
  ])("is refused when only one copy is readable (%s is not)", async (_w, c) => {
    await addClient(CA, SHARED, { copy: c.client });
    await addClient(CB, null);
    await addAlbum("vip", CB, SHARED, { copy: c.album });
    const { result, n } = await derivations(() => move("vip", CA));
    expect(result.ok).toBe(false);
    expect((await albumRow("vip")).clientId).toBe(CB);
    expect(n).toBe(1);
  });

  it("goes through with a different PIN, or when neither copy is readable", async () => {
    await addClient(CA, SHARED, { copy: false });
    await addAlbum("vip", null, "another-pin");
    await addAlbum("old", null, SHARED, { copy: false });
    expect((await move("vip", CA)).ok).toBe(true);
    const { result, n } = await derivations(() => move("old", CA));
    expect(result.ok).toBe(true);
    expect(n).toBe(0);
  });
});

// Owner: a PIN another client already uses is the admin's choice: saved, with a
// warning that names that client.
describe("a PIN another client uses", () => {
  /** A client with PIN `pin` and a chosen name, in this tenant or another. */
  async function other(
    name: string,
    pin: string,
    { copy = true, tenantId = TENANT_1_ID, id = CB } = {},
  ) {
    const made = await pinColumns(
      e,
      { tenantId, table: "clients", rowId: id },
      pin,
    );
    await db.insert(schema.clients).values({
      tenantId,
      id,
      slug: `other-${id.slice(-2)}`,
      name,
      ...(copy ? made : { ...made, pinEnc: null }),
    });
  }
  const galleryHash = async (slug: string) => (await albumRow(slug)).pinHash;
  const saves = [
    ["client PIN", (lang: string) => clientPin(SHARED, lang), clientHash],
    [
      "album PIN",
      (lang: string) => albumPin("vip", SHARED, lang),
      () => galleryHash("vip"),
    ],
  ] as const;

  describe.each(saves)("saving a %s", (_which, save, stored) => {
    beforeEach(async () => {
      await addClient(CA, null);
      await addAlbum("vip", CA, null);
    });

    it.each([
      ["es", /Aviso: el cliente Boda Ruiz usa el mismo PIN/],
      ["en", /Note: the client Boda Ruiz uses the same PIN/],
    ])("saves and warns, naming the client (%s)", async (lang, text) => {
      await other("Boda Ruiz", SHARED);
      const { result, n } = await derivations(() => save(lang));
      expect(result.ok).toBe(true);
      expect(result.message).toMatch(text);
      expect(result.message).not.toContain(SHARED);
      expect(await stored()).toMatch(/^pbkdf2\$/);
      expect(n).toBe(1); // hashing the new PIN only, none per client
    });

    it("says nothing for a different PIN", async () => {
      await other("Boda Ruiz", "another-pin");
      const result = await save("es");
      expect(result.ok).toBe(true);
      expect(result.message).not.toContain("Boda Ruiz");
    });

    it("skips a client whose PIN has no readable copy", async () => {
      await other("Boda Ruiz", SHARED, { copy: false });
      const { result, n } = await derivations(() => save("es"));
      expect(result.ok).toBe(true);
      expect(result.message).not.toContain("Boda Ruiz");
      expect(n).toBe(1);
    });

    it("never looks at, or names, a client of another tenant", async () => {
      await addTenant(TB, "otro");
      await other("Ajeno", SHARED, { tenantId: TB });
      const result = await save("es");
      expect(result.ok).toBe(true);
      expect(result.message).not.toContain("Ajeno");
    });
  });

  it("the client's own earlier PIN is not another client's", async () => {
    await addClient(CA, SHARED);
    const result = await clientPin(SHARED);
    expect(result.ok).toBe(true);
    expect(result.message).not.toContain(CA);
  });

  it.each([
    ["client", () => clientPin(SHARED)],
    ["album", () => albumPin("vip", SHARED)],
  ])("costs one D1 query however many clients (%s)", async (_w, save) => {
    await addClient(CA, null);
    await addAlbum("vip", CA, null);
    const count = async () => {
      const spy = vi.spyOn(env.DB, "prepare");
      await save();
      const n = spy.mock.calls.length;
      spy.mockRestore();
      return n;
    };
    await other("Uno", "pin-uno-1", { id: CB });
    const one = await count();
    for (const i of [3, 4, 5])
      await other(`N${i}`, `pin-nn-${i}`, {
        id: `cccccccc-0000-0000-0000-0000000000d${i}`,
      });
    expect(await count()).toBe(one);
  });
});
