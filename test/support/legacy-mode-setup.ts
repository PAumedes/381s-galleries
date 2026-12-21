import { env } from "cloudflare:workers";

// vitest reads vars from wrangler.jsonc, which (T7.9) sets the multi-tenant
// vars of production. The suite's baseline is legacy single-tenant mode (an
// ABSENT TENANT_BASE_DOMAIN); tests that need multi-tenant mode set the vars
// themselves, and test/production-multi-tenant.test.ts reads the real file.
const vars = env as unknown as Record<string, string | undefined>;
delete vars.TENANT_BASE_DOMAIN;
delete vars.OAUTH_CALLBACK_ORIGIN;
