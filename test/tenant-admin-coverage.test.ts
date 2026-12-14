import { describe, expect, it } from "vitest";

/**
 * T7.4 route coverage: every route module under app/routes that is an admin
 * surface (admin.*, api.admin.*, and anything routes.ts mounts under /admin or
 * /api/admin) must reach `requireAdmin` / `adminAction` (the tenant admin
 * check, which takes the Host's tenant id) from its loader/action, directly or
 * through the lib modules it imports. A new admin route that skips it fails here.
 */
const routes = import.meta.glob("../app/routes/*.tsx", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;
const libs = import.meta.glob("../app/lib/**/*.ts", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;
const routesTs = (
  import.meta.glob("../app/routes.ts", {
    query: "?raw",
    import: "default",
    eager: true,
  }) as Record<string, string>
)["../app/routes.ts"];

const GUARD = /\b(requireAdmin|adminAction)\(\s*[\w.]+,\s*[\w.]+,\s*[\w.()]+/;
const base = (p: string) => p.slice(p.lastIndexOf("/") + 1);

function resolve(from: string, spec: string): string | null {
  const parts = from.split("/").slice(0, -1);
  for (const seg of spec.split("/")) {
    if (seg === "..") parts.pop();
    else if (seg !== ".") parts.push(seg);
  }
  const stem = parts.join("/");
  return (
    [`${stem}.ts`, `${stem}.tsx`, `${stem}/index.ts`].find(
      (c) => c in libs || c in routes,
    ) ?? null
  );
}

/** The module's source plus every relative import of it, transitively, within lib. */
function closure(path: string): string {
  const seen = new Set<string>();
  const stack = [path];
  let out = "";
  while (stack.length) {
    const p = stack.pop()!;
    if (seen.has(p)) continue;
    seen.add(p);
    const src = libs[p] ?? routes[p] ?? "";
    out += `\n${src}`;
    for (const m of src.matchAll(/from\s+"(\.{1,2}\/[^"]+)"/g)) {
      const r = resolve(p, m[1]);
      if (r && r in libs) stack.push(r);
    }
  }
  return out;
}

const isRouteWithHandler = (src: string) =>
  /export\s+(async\s+)?function\s+(loader|action)\b/.test(src);
const adminRoutes = Object.entries(routes).filter(
  ([p, src]) =>
    /^(admin|api\.admin)\./.test(base(p)) && isRouteWithHandler(src),
);

describe("T7.4 route coverage: every admin route goes through the tenant admin check", () => {
  it("finds the admin routes (the scan itself works)", () => {
    expect(adminRoutes.length).toBeGreaterThanOrEqual(18);
  });
  it.each(adminRoutes.map(([p]) => [base(p), p] as const))(
    "%s reaches requireAdmin/adminAction with the tenant id",
    (_name, p) => {
      expect(closure(p)).toMatch(GUARD);
    },
  );
  it("every route routes.ts mounts under /admin or /api/admin is named admin.* or api.admin.* (so the scan sees it)", () => {
    const mounted = [
      ...routesTs.matchAll(/route\(\s*"([^"]+)",\s*"routes\/([^"]+)"/g),
    ];
    expect(mounted.length).toBeGreaterThan(20);
    for (const [, path, file] of mounted) {
      if (/^(admin|api\/admin)(\/|$)/.test(path)) {
        expect(file).toMatch(/^(admin|api\.admin)[.\w$-]*\.tsx$/);
      }
    }
  });
  it("no admin route is public by accident: the only admin-named modules without a loader/action are layouts or components", () => {
    const silent = Object.entries(routes)
      .filter(([p]) => /^(admin|api\.admin)\./.test(base(p)))
      .filter(([, src]) => !isRouteWithHandler(src))
      .map(([p]) => base(p));
    expect(silent).toEqual([]);
  });
  it("the Worker hands the tenant id to the admin asset guard, and the tenant gate runs first", async () => {
    const worker = (await import("../workers/app.ts?raw")).default;
    expect(worker).toMatch(
      /adminAssetResponse\(\s*request,\s*env,\s*gate\.tenant\.id\s*\)/,
    );
  });
  it("the admin guards take the tenant id as a required parameter (no default, no env fallback)", async () => {
    const auth = (await import("../app/lib/server/auth.ts?raw")).default;
    expect(auth).toMatch(
      /export async function requireAdmin\(\s*request: Request,\s*env: AdminEnv,\s*tenantId: string,\s*\)/,
    );
    expect(auth).toMatch(
      /export function isAdmin\(\s*request: Request,\s*env: AdminEnv,\s*tenantId: string,\s*\)/,
    );
  });
});
