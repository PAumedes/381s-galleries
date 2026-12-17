import { env } from "cloudflare:workers";
import { RouterContextProvider } from "react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { executionContext, tenantContext } from "../app/lib/server/context";
import { migrateDb } from "./support/d1";

/**
 * T7.4 route coverage, at RUNTIME. The route list comes from routes.ts (every
 * `routes/<file>` it mounts, with its URL path); each module is imported and
 * its exported loader and action are CALLED unauthenticated on a tenant host.
 * An admin route must answer 401 (or the uniform 404) before reading anything:
 * zero D1 statements. A route is "admin" when it is mounted under /admin or
 * /api/admin, is named admin.* / api.admin.*, or its import closure reaches an
 * admin guard (requireAdmin / adminAction / isAdmin). Every other route must be
 * on the explicit PUBLIC list, so a new route has to be classified by a human:
 * a new admin route that skips the guard either fails the runtime check or
 * fails the "unclassified route" check.
 */
const T2 = "00000000-0000-4000-8000-0000000000b2";
const routeModules = import.meta.glob("../app/routes/*.tsx") as Record<
  string,
  () => Promise<Record<string, unknown>>
>;
const raw = (p: Record<string, string>) => p;
const sources = raw(
  import.meta.glob(["../app/routes/*.tsx", "../app/lib/**/*.ts"], {
    query: "?raw",
    import: "default",
    eager: true,
  }) as Record<string, string>,
);
const routesTs = (
  import.meta.glob("../app/routes.ts", {
    query: "?raw",
    import: "default",
    eager: true,
  }) as Record<string, string>
)["../app/routes.ts"];

/** Public routes (no admin data): any other mounted route must be an admin one. */
const PUBLIC = new Set([
  "home.tsx",
  "privacy.tsx",
  "privacidad.tsx",
  "img.$photoId.$variant.tsx",
  "brand.logo.$variant.tsx",
  "brand.client-logo.$client.tsx",
  "dl.$token.tsx",
  "manifest.tsx",
  "api.g.$slug.manifest.tsx",
  "api.g.$slug.visitor.tsx",
  "api.g.$slug.favorites.tsx",
  "api.g.$slug.approvals.tsx",
  "api.g.$slug.download-tokens.tsx",
  "api.g.$slug.bulk.tsx",
  "$client.$album.tsx",
  "$slug.tsx",
]);
const GUARD = /(?<!function )\b(requireAdmin|adminAction|isAdmin)\(/;

function resolve(from: string, spec: string): string | null {
  const parts = from.split("/").slice(0, -1);
  for (const seg of spec.split("/")) {
    if (seg === "..") parts.pop();
    else if (seg !== ".") parts.push(seg);
  }
  const stem = parts.join("/");
  return (
    [`${stem}.ts`, `${stem}.tsx`, `${stem}/index.ts`].find(
      (c) => c in sources,
    ) ?? null
  );
}
function closure(path: string): string {
  const seen = new Set<string>();
  const stack = [path];
  let out = "";
  while (stack.length) {
    const p = stack.pop()!;
    if (seen.has(p)) continue;
    seen.add(p);
    const src = sources[p] ?? "";
    // The guards' own modules define them; only their call sites count.
    if (!/\/lib\/server\/(auth|admin)\.ts$/.test(p)) out += `\n${src}`;
    for (const m of src.matchAll(/from\s+"(\.{1,2}\/[^"]+)"/g)) {
      const r = resolve(p, m[1]);
      if (r && r.includes("/lib/")) stack.push(r);
    }
  }
  return out;
}

/** Mounted routes: [url path, file]. Nested children carry their own relative path. */
const mounted = [
  ...routesTs.matchAll(
    /(?:route\(\s*"([^"]*)",\s*|index\()\s*"routes\/([^"]+)"/g,
  ),
].map(([, path, file]) => ({ path: path ?? "", file }));

const isAdminRoute = ({ path, file }: { path: string; file: string }) =>
  /^(admin|api\/admin)(\/|$)/.test(path) ||
  /^(admin|api\.admin)\./.test(file) ||
  GUARD.test(closure(`../app/routes/${file}`));

const adminRoutes = mounted.filter(isAdminRoute);

let spy: ReturnType<typeof vi.spyOn>;
let prepared = 0;
beforeAll(migrateDb);
afterEach(() => spy?.mockRestore());

function countD1() {
  prepared = 0;
  const real = env.DB.prepare.bind(env.DB);
  spy = vi.spyOn(env.DB, "prepare").mockImplementation(((q: string) => {
    prepared++;
    return real(q);
  }) as never);
}

const params = new Proxy({}, { get: () => "x" }) as Record<string, string>;
function contextFor(tenantId: string) {
  const c = new RouterContextProvider();
  c.set(tenantContext, { id: tenantId } as never);
  c.set(executionContext, {
    waitUntil() {},
    passThroughException() {},
  } as never);
  return c;
}
async function outcome(p: () => unknown): Promise<number | "returned"> {
  try {
    const v = await p();
    return v instanceof Response ? v.status : "returned";
  } catch (e) {
    return e instanceof Response ? e.status : -1;
  }
}

describe("T7.4 runtime route coverage: every admin route refuses an anonymous caller before any D1 read", () => {
  it("discovers the routes from routes.ts (the scan itself works)", () => {
    expect(mounted.length).toBeGreaterThan(30);
    expect(adminRoutes.length).toBeGreaterThanOrEqual(18);
    for (const f of mounted.map((m) => m.file))
      expect(`../app/routes/${f}` in routeModules).toBe(true);
  });
  it("T7.8: the tenant manager is mounted under /admin and counted as an admin route", () => {
    expect(adminRoutes.filter((r) => r.file === "admin.tenants.tsx")).toEqual([
      { path: "tenants", file: "admin.tenants.tsx" },
    ]);
    expect(routesTs).toMatch(
      /route\("admin", "routes\/admin\.tsx", \[[\s\S]*route\("tenants", "routes\/admin\.tenants\.tsx"\)/,
    );
  });
  it("every mounted route is classified: admin (guarded) or on the explicit PUBLIC list", () => {
    const unclassified = mounted
      .filter((m) => !isAdminRoute(m) && !PUBLIC.has(m.file))
      .map((m) => m.file);
    expect(unclassified).toEqual([]);
    for (const m of mounted.filter((m) => PUBLIC.has(m.file)))
      expect(m.path).not.toMatch(/admin/);
  });

  const cases = adminRoutes.flatMap((r) =>
    (["loader", "action"] as const).map(
      (h) => [`${r.file} ${h}`, r, h] as const,
    ),
  );
  it.each(cases)("%s", async (_n, r, handler) => {
    const mod = await routeModules[`../app/routes/${r.file}`]();
    const fn = mod[handler] as undefined | ((a: unknown) => unknown);
    if (typeof fn !== "function") return; // no such handler on this route
    const url = `https://dos.shots.ar/${r.path.startsWith("/") ? r.path.slice(1) : r.path || "admin"}`;
    for (const method of ["GET", "POST"]) {
      countD1();
      const request = new Request(url.replace(/:(\w+)/g, "x"), {
        method,
        ...(method === "POST"
          ? {
              body: new URLSearchParams({ intent: "save" }),
            }
          : {}),
      });
      const status = await outcome(() =>
        fn({ request, params, context: contextFor(T2) }),
      );
      expect([401, 404]).toContain(status);
      expect(prepared).toBe(0);
      spy.mockRestore();
    }
  });
});
