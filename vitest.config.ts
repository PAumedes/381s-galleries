import path from "node:path";
import {
  cloudflareTest,
  readD1Migrations,
} from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";

export default defineConfig(async () => {
  const migrations = await readD1Migrations(
    path.join(import.meta.dirname, "migrations"),
  );
  return {
    test: {
      projects: [
        {
          // Server code: runs inside the Workers runtime.
          plugins: [
            cloudflareTest({
              // Hermetic: miniflare bindings below set every var/secret the app
              // reads, so a developer's .dev.vars can't leak into tests.
              wrangler: { configPath: "./wrangler.jsonc" },
              miniflare: {
                bindings: {
                  TEST_MIGRATIONS: migrations,
                  SESSION_SECRET: "test-session-secret-0123456789-abcdefghij",
                  DOWNLOAD_SECRET: "test-download-secret-0123456789-abcdefghij",
                  // fixed random 32 bytes, base64
                  TOKEN_KEY: "yogTK+cwJid8noG4Vt0xD2UnRFi5DXpIYNqlDl+l0HE=",
                  ADMIN_EMAIL: "Admin@Example.com",
                  STUDIO_NAME: "381 Studios",
                  PUBLIC_ORIGIN: "https://gallery.381studios.ar",
                  ALLOW_DEV_ADMIN: "",
                  DRIVE_MODE: "mock",
                  ACCESS_TEAM_DOMAIN: "",
                  ACCESS_AUD: "",
                  GOOGLE_CLIENT_ID: "",
                  GOOGLE_CLIENT_SECRET: "",
                },
              },
            }),
          ],
          test: {
            name: "workers",
            include: ["test/**/*.test.ts", "app/**/*.test.ts"],
            // The shared CI runner is slow: tests that seed D1 and run a sync
            // passed locally but hit the 5 s default there (flaky deploys).
            testTimeout: 20_000,
            // T7.2z: statements through forTenant must name tenant_id.
            setupFiles: [
              "test/support/tenant-sql-guard-setup.ts",
              "test/support/legacy-mode-setup.ts",
            ],
          },
        },
        {
          // Node scripts (setup-cloudflare.mjs): plain Node, no Workers runtime.
          test: {
            name: "scripts",
            environment: "node",
            // Real-Chrome tests start a browser in beforeAll; on the shared CI
            // runner that can pass the 10 s default hook timeout.
            testTimeout: 30_000,
            hookTimeout: 60_000,
            setupFiles: ["test/support/temp-dir-setup.mjs"],
            include: [
              "test/scripts/**/*.test.mjs",
              "test/adversarial/**/*.node.test.mjs",
            ],
          },
        },
        {
          // Client components: DOM tests.
          oxc: { jsx: { runtime: "automatic" } },
          test: {
            name: "dom",
            environment: "happy-dom",
            testTimeout: 30_000,
            hookTimeout: 60_000,
            include: [
              "test/dom/**/*.test.tsx",
              "test/adversarial/**/*.test.tsx",
            ],
            setupFiles: [
              "test/dom/setup.ts",
              "test/support/temp-dir-setup.mjs",
            ],
          },
        },
      ],
    },
  };
});
