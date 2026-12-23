import { env } from "cloudflare:workers";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { TENANT_1_ID } from "../app/lib/constants";
import {
  clientAction,
  clientEditData,
  clientsListData,
  createClientAction,
} from "../app/lib/server/admin-clients";
import { legacyGalleryRedirect } from "../app/lib/server/admin-legacy";
import { galleryAction } from "../app/lib/server/admin-galleries";
import { helpData } from "../app/lib/server/admin-help";
import {
  tenantsAction,
  tenantsListData,
} from "../app/lib/server/admin-tenants";
import { wizardAction, wizardData } from "../app/lib/server/admin-wizard";
import { handleCallback } from "../app/lib/server/google-oauth-callback";
import { handleConnect } from "../app/lib/server/google-oauth-flow";
import { signOAuthState } from "../app/lib/server/oauth-state";
import { clearTenantCache } from "../app/lib/server/tenant-resolve";
import { adminIndexData } from "../app/routes/admin._index";
import { activityData } from "../app/routes/admin.g.$id.activity";
import { csvResponse } from "../app/routes/admin.g.$id.activity-csv";
import { cardData } from "../app/routes/admin.g.$id.card";
import { favoritesData } from "../app/routes/admin.g.$id.favorites";
import { txtResponse } from "../app/routes/admin.g.$id.favorites-txt";
import { previewData } from "../app/routes/admin.g.$id.preview";
import { editData } from "../app/routes/admin.g.$id";
import { serveAdminImage } from "../app/routes/admin.img.$photoId.$variant";
import { setupAction, setupData } from "../app/routes/admin.setup";
import { adminLayoutData } from "../app/routes/admin";
import { handleSync } from "../app/routes/api.admin.sync";
import { accessEnv, installAccess } from "./support/access-jwt";
import { migrateDb } from "./support/d1";

const T2 = "00000000-0000-4000-8000-0000000000b2";
const ALICE = "alice@a.test"; // admin of tenant #1 only
const BOB = "bob@b.test"; // admin of tenant 2 only
const multi = {
  ...env,
  ...accessEnv,
  DRIVE_MODE: "google",
  TENANT_BASE_DOMAIN: "shots.ar",
} as Env;
const HOST = "https://dos.shots.ar";
const GID = "99999999-0000-4000-8000-00000000aaaa";
const ctx = { waitUntil() {} };

type Call = (req: Request, t: string) => Promise<unknown>;
/** Every admin loader/action/resource body, as the route calls it. `readOnly` ones are also run as the real admin. */
const CALLS: {
  name: string;
  path: string;
  readOnly: boolean;
  run: Call;
  method?: "POST";
}[] = [
  {
    name: "admin layout",
    path: "/admin",
    readOnly: true,
    run: (r, t) => adminLayoutData(r, multi, t),
  },
  {
    name: "admin index",
    path: "/admin",
    readOnly: true,
    run: (r, t) => adminIndexData(r, multi, t),
  },
  {
    name: "setup loader",
    path: "/admin/setup",
    readOnly: true,
    run: (r, t) => setupData(r, multi, t),
  },
  {
    name: "setup action",
    path: "/admin/setup",
    readOnly: false,
    method: "POST",
    run: (r, t) => setupAction(r, multi, t),
  },
  {
    name: "help",
    path: "/admin/ayuda",
    readOnly: true,
    run: (r, t) => helpData(r, multi, t),
  },
  {
    name: "wizard loader",
    path: "/admin/empezar",
    readOnly: true,
    run: (r, t) => wizardData(r, multi, t),
  },
  {
    name: "wizard action",
    path: "/admin/empezar",
    readOnly: false,
    method: "POST",
    run: (r, t) => wizardAction(r, multi, t),
  },
  {
    name: "clients list",
    path: "/admin/clients",
    readOnly: true,
    run: (r, t) => clientsListData(r, multi, t),
  },
  {
    name: "client create",
    path: "/admin/clients",
    readOnly: false,
    method: "POST",
    run: (r, t) => createClientAction(r, multi, t),
  },
  {
    name: "client edit loader",
    path: `/admin/clients/${GID}`,
    readOnly: true,
    run: (r, t) => clientEditData(r, multi, t, GID),
  },
  {
    name: "client action",
    path: `/admin/clients/${GID}`,
    readOnly: false,
    method: "POST",
    run: (r, t) => clientAction(r, multi, t, GID),
  },
  {
    name: "tenants loader (T7.8)",
    path: "/admin/tenants",
    readOnly: true,
    run: (r, t) => tenantsListData(r, multi, t),
  },
  {
    name: "tenants action (T7.8)",
    path: "/admin/tenants",
    readOnly: false,
    method: "POST",
    run: (r, t) => tenantsAction(r, multi, t),
  },
  {
    name: "gallery edit loader",
    path: `/admin/g/${GID}`,
    readOnly: true,
    run: (r, t) => editData(r, multi, GID, t),
  },
  {
    name: "gallery action",
    path: `/admin/g/${GID}`,
    readOnly: false,
    method: "POST",
    run: (r, t) => galleryAction(r, multi, t, GID),
  },
  {
    name: "activity",
    path: `/admin/g/${GID}/activity`,
    readOnly: true,
    run: (r, t) => activityData(r, multi, GID, t),
  },
  {
    name: "favorites",
    path: `/admin/g/${GID}/favorites`,
    readOnly: true,
    run: (r, t) => favoritesData(r, multi, GID, t),
  },
  {
    name: "activity csv",
    path: `/admin/g/${GID}/activity.csv`,
    readOnly: true,
    run: (r, t) => csvResponse(r, multi, GID, t),
  },
  {
    name: "favorites txt",
    path: `/admin/g/${GID}/favorites.txt`,
    readOnly: true,
    run: (r, t) => txtResponse(r, multi, GID, t),
  },
  {
    name: "print card",
    path: `/admin/g/${GID}/card`,
    readOnly: true,
    run: (r, t) => cardData(r, multi, GID, t),
  },
  {
    name: "preview",
    path: `/admin/g/${GID}/preview`,
    readOnly: true,
    run: (r, t) => previewData(r, multi, GID, t),
  },
  {
    name: "old gallery address",
    path: `/admin/g/${GID}`,
    readOnly: true,
    run: (r, t) => legacyGalleryRedirect(r, multi, t, GID, ""),
  },
  {
    name: "admin image",
    path: `/admin/img/${GID}/thumb`,
    readOnly: false,
    run: (r, t) =>
      serveAdminImage(r, { photoId: GID, variant: "thumb" }, multi, ctx, {
        tenantId: t,
        drive: undefined as never,
      }),
  },
  {
    name: "google connect",
    path: "/admin/google/connect",
    readOnly: false,
    run: (r, t) => handleConnect(r, multi as never, t),
  },
  {
    name: "google callback",
    path: "/admin/google/callback?code=x&state=y",
    readOnly: false,
    // The callback takes its tenant from the signed state, on the fixed host.
    run: async (r, t) =>
      handleCallback(
        new Request(
          `${multi.PUBLIC_ORIGIN}/admin/google/callback?code=x&state=${await signOAuthState(multi, { t, a: "x" })}`,
          { headers: r.headers },
        ),
        multi as never,
      ),
  },
  {
    name: "api sync (GET)",
    path: "/api/admin/sync",
    readOnly: false,
    run: (r, t) => handleSync(r, multi, t, undefined, ctx),
  },
  {
    name: "api sync (POST)",
    path: "/api/admin/sync",
    readOnly: false,
    method: "POST",
    run: (r, t) => handleSync(r, multi, t, undefined, ctx),
  },
];

let access: Awaited<ReturnType<typeof installAccess>>;
beforeAll(async () => {
  await migrateDb();
  await env.DB.prepare(
    "INSERT OR IGNORE INTO tenants (id, subdomain, name, timezone, locale) VALUES (?, 'dos', 'Dos', 'UTC', 'es')",
  )
    .bind(T2)
    .run();
});
beforeEach(async () => {
  clearTenantCache();
  access = await installAccess();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM tenant_admins"),
    env.DB.prepare(
      "INSERT INTO tenant_admins (email, tenant_id) VALUES (?, ?)",
    ).bind(ALICE, TENANT_1_ID),
    env.DB.prepare(
      "INSERT INTO tenant_admins (email, tenant_id) VALUES (?, ?)",
    ).bind(BOB, T2),
  ]);
});
afterEach(() => vi.unstubAllGlobals());

const status = async (p: Promise<unknown>) => {
  try {
    const v = await p;
    return v instanceof Response ? v.status : 200;
  } catch (e) {
    return e instanceof Response ? e.status : -1;
  }
};
const reqFor = async (
  c: (typeof CALLS)[number],
  email: string | null,
  host = HOST,
) => {
  const url = `${host}${c.path}`;
  const init: RequestInit =
    c.method === "POST"
      ? { method: "POST", body: new URLSearchParams({ intent: "save" }) }
      : {};
  return email ? access.as(url, email, init) : new Request(url, init);
};

describe("T7.4 every admin route: the admin of tenant 1 is nobody on tenant 2's host", () => {
  it.each(CALLS.map((c) => [c.name, c] as const))("%s", async (_n, c) => {
    const anon = await status(c.run(await reqFor(c, null), T2));
    const alice = await status(c.run(await reqFor(c, ALICE), T2));
    const aliceCookie = await status(
      c.run(
        new Request(`${HOST}${c.path}`, {
          method: c.method ?? "GET",
          headers: { Cookie: `CF_Authorization=${await access.jwtFor(ALICE)}` },
        }),
        T2,
      ),
    );
    expect(anon).toBe(401);
    expect(alice).toBe(anon);
    expect(aliceCookie).toBe(anon);
  });
  it("the unauthenticated body is the same 'Unauthorized' for everyone", async () => {
    for (const c of CALLS) {
      for (const email of [null, ALICE]) {
        const body = await c.run(await reqFor(c, email), T2).then(
          () => "ok",
          (e: unknown) => (e instanceof Response ? e.text() : "?"),
        );
        expect(body).toBe("Unauthorized");
      }
    }
  });
  it.each(CALLS.filter((c) => c.readOnly).map((c) => [c.name, c] as const))(
    "%s: the admin of tenant 2 is let in (whatever the page answers, not a 401)",
    async (_n, c) => {
      expect(await status(c.run(await reqFor(c, BOB), T2))).not.toBe(401);
    },
  );
  it.each(CALLS.map((c) => [c.name, c] as const))(
    "%s: tenant 2's admin is nobody on tenant #1",
    async (_n, c) => {
      expect(
        await status(
          c.run(await reqFor(c, BOB, "https://studio.shots.ar"), TENANT_1_ID),
        ),
      ).toBe(401);
    },
  );
});

describe("T7.4 root loader: admin strings go only to a verified admin of the Host's tenant", () => {
  it("is wired with the tenant of the request", async () => {
    const root = (await import("../app/root.tsx?raw")).default;
    expect(root).toMatch(
      /rootData\(\s*request,\s*env,\s*context\.get\(tenantContext\)/,
    );
    const src = (await import("../app/lib/server/root-data.ts?raw")).default;
    expect(src).toMatch(/isAdmin\(\s*request,\s*env,\s*tenantIdOf\(tenant\)/);
  });
});
