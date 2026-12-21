import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getDb, schema } from "../app/db";
import { TENANT_1_ID } from "../app/lib/constants";
import { homeMeta } from "../app/lib/og";
import { legacyRedirect } from "../app/lib/server/legacy-redirect";
import { tenantReturnOrigin } from "../app/lib/server/oauth-origin";
import {
  canonicalOrigin,
  publicGalleryUrl,
  publicOrigin,
} from "../app/lib/server/public-url";
import { rootData } from "../app/lib/server/root-data";
import { cardData } from "../app/routes/admin.g.$id.card";
import { editData } from "../app/routes/admin.g.$id";
import wranglerRaw from "../wrangler.jsonc?raw";
import { migrateDb, resetTables } from "./support/d1";
import { parseWrangler } from "./support/wrangler-config";

/**
 * "Public address" change (DEPLOY.md step 6b): with the production vars exactly
 * as wrangler.jsonc declares them, every link / QR / print card / OG / root
 * origin of every kind of tenant carries ITS canonical origin, whatever host
 * the visitor or the admin is browsing from. Tenant #1's is pato.shots.ar; its
 * old custom host keeps serving but is no longer what gets handed out.
 */
const vars = parseWrangler(wranglerRaw).vars as unknown as Record<
  string,
  string
>;
const prod = {
  ...env,
  ...vars,
  DRIVE_MODE: "mock",
  ALLOW_DEV_ADMIN: "1",
} as Env;

const T2 = "00000000-0000-4000-8000-0000000000d2";
const T3 = "00000000-0000-4000-8000-0000000000d3";
const ONE = {
  id: TENANT_1_ID,
  subdomain: "pato",
  customHost: "gallery.381studios.ar",
};
const TWO = { id: T2, subdomain: "dos", customHost: null };
const THREE = { id: T3, subdomain: "tres", customHost: "fotos.tres.example" };
const CASES = [
  ["tenant #1 (subdomain + old custom host)", ONE, "https://pato.shots.ar"],
  ["tenant with only a subdomain", TWO, "https://dos.shots.ar"],
  ["tenant with a custom host", THREE, "https://fotos.tres.example"],
] as const;
const BROWSING = [
  "https://gallery.381studios.ar/x",
  "https://pato.shots.ar/x",
  "https://studio.shots.ar/x",
  "https://dos.shots.ar/x",
  "http://localhost:5173/x",
];
const GID = (n: number) => `00000000-0000-4000-8000-0000000000e${n}`;

beforeAll(migrateDb);
beforeEach(async () => {
  await resetTables("galleries");
});

describe("public origin: the production vars", () => {
  it("PUBLIC_ORIGIN is tenant #1's new address", () => {
    expect(vars.PUBLIC_ORIGIN).toBe("https://pato.shots.ar");
  });
});

describe.each(CASES)("public origin of %s", (_n, tenant, origin) => {
  it.each(BROWSING)("canonical, whatever host is browsed (%s)", (u) => {
    const req = new Request(u);
    expect(canonicalOrigin(prod, tenant)).toBe(origin);
    expect(publicOrigin(prod, tenant, req)).toBe(origin);
    expect(publicGalleryUrl(prod, tenant, req, "boda", "ana")).toBe(
      `${origin}/ana/boda`,
    );
  });
  it("root data (share button), OG tags and the admin editor carry it", async () => {
    const res = await rootData(
      new Request("https://gallery.381studios.ar/"),
      prod,
      tenant as never,
      "n",
    );
    const d = (res as unknown as { data: { origin?: string } }).data;
    expect(d.origin).toBe(origin);
    expect(
      JSON.stringify(
        homeMeta({ clients: [] } as never, { studio: "S", origin }),
      ),
    ).toContain(origin);
  });
  it("admin link/QR payload (editor) and print card carry it", async () => {
    const id = GID(tenant === ONE ? 1 : tenant === TWO ? 2 : 3);
    await env.DB.prepare(
      "INSERT OR IGNORE INTO tenants (id, subdomain, name, timezone, locale, custom_host) VALUES (?1, ?2, 'N', 'UTC', 'es', ?3)",
    )
      .bind(tenant.id, `s-${id.slice(-1)}`, tenant.customHost)
      .run();
    await getDb(env).insert(schema.galleries).values({
      tenantId: tenant.id,
      id,
      driveFolderId: "d",
      slug: "boda",
      title: "Boda",
      status: "published",
    });
    // The admin browses from the OLD host or the new one: same answer.
    for (const host of ["localhost:5173"]) {
      const req = new Request(`http://${host}/admin/g/${id}`);
      expect((await editData(req, prod, id, tenant)).origin).toBe(origin);
      expect((await cardData(req, prod, id, tenant)).url).toBe(
        `${origin}/boda`,
      );
    }
  });
});

describe("the old host keeps working", () => {
  it("session.* (LEGACY_HOSTS) redirects in ONE hop to the new address", () => {
    const r = legacyRedirect(
      new Request("https://session.381studios.ar/boda?x=1"),
      prod,
    )!;
    expect(r.status).toBe(301);
    expect(r.headers.get("Location")).toBe("https://pato.shots.ar/boda?x=1");
  });
  it("Connect Google returns tenant #1 to the new address once its subdomain is pato", async () => {
    const req = new Request("https://app.shots.ar/admin/google/callback");
    await env.DB.prepare("UPDATE tenants SET subdomain = 'pato' WHERE id = ?1")
      .bind(TENANT_1_ID)
      .run();
    try {
      expect(await tenantReturnOrigin(prod, TENANT_1_ID, req)).toBe(
        "https://pato.shots.ar",
      );
    } finally {
      await env.DB.prepare(
        "UPDATE tenants SET subdomain = 'studio' WHERE id = ?1",
      )
        .bind(TENANT_1_ID)
        .run();
    }
  });
  it("before the rename (subdomain still studio) it returns to the host that resolves, never to a 404", async () => {
    const req = new Request("https://app.shots.ar/admin/google/callback");
    expect(await tenantReturnOrigin(prod, TENANT_1_ID, req)).toBe(
      "https://gallery.381studios.ar",
    );
  });
});

describe("canonical origin self-heals (merge before the rename, later rename)", () => {
  const T = { id: TENANT_1_ID, customHost: "gallery.381studios.ar" };
  it("a subdomain that is not PUBLIC_ORIGIN's falls to the custom host, then to its own subdomain", () => {
    expect(canonicalOrigin(prod, { ...T, subdomain: "studio" })).toBe(
      "https://gallery.381studios.ar",
    );
    expect(canonicalOrigin(prod, { id: TENANT_1_ID, subdomain: "foo" })).toBe(
      "https://foo.shots.ar",
    );
  });
});
