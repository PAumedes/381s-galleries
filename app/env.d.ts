// Secrets are not in wrangler.jsonc (they come from `wrangler secret put` or
// `.dev.vars`), so `wrangler types` does not always know them. Declare them
// here; identical redeclarations by `wrangler types` merge without conflict.
interface __SecretEnv {
  SESSION_SECRET: string;
  DOWNLOAD_SECRET: string;
  /** Base64 32-byte key: `openssl rand -base64 32`. */
  TOKEN_KEY: string;
  ADMIN_EMAIL: string;
  /** Zero Trust team domain, e.g. `myteam.cloudflareaccess.com` (no scheme). */
  ACCESS_TEAM_DOMAIN: string;
  /** Access application Audience (AUD) tag. */
  ACCESS_AUD: string;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  /** Local dev only ("1" enables the header-less admin bypass in mock mode). */
  ALLOW_DEV_ADMIN?: string;
  /** Studio IANA timezone for admin dates (invalid/unset = Buenos Aires). */
  TIMEZONE?: string;
  /**
   * Base domain(s) of the multi-tenant site, e.g. `shots.ar` (comma-separated).
   * Unset = legacy single-tenant mode: every Host is tenant #1 (T7.1).
   */
  TENANT_BASE_DOMAIN?: string;
  /**
   * "1" (exactly) with TENANT_BASE_DOMAIN set: tenant #1's old custom_host
   * answers 308 to its subdomain (T7.10). Unset = off, no extra query.
   */
  LEGACY_HOST_REDIRECT?: string;
  /**
   * D1 queries one invocation may make: unset = the Workers Free 50 (the cron
   * tick keeps its sync inside it). Workers Paid: set e.g. "1000" (T7.6).
   */
  D1_QUERIES_PER_INVOCATION?: string;
  /**
   * The ONE origin Google redirects every tenant's OAuth flow to (T7.5), e.g.
   * `https://gallery.381studios.ar`; its `/admin/google/callback` is the single
   * authorised redirect URI of the Google Cloud client. Unset = tenant #1's
   * PUBLIC_ORIGIN (today's value, nothing to reconfigure). Set but unusable
   * (not https, a path, credentials) = every connect fails closed.
   */
  OAUTH_CALLBACK_ORIGIN?: string;
  /**
   * "1" lets tenant #1 WRITE the v2 token envelope (T7.5). Unset/anything else:
   * tenant #1 keeps writing the legacy one, which the previous release reads,
   * so a rollback never disconnects the owner. Reads accept both always.
   */
  TOKEN_V2_TENANT1?: string;
  /** Optional public contact email shown on /privacy (unset by default). */
  PUBLIC_CONTACT_EMAIL?: string;
}
declare namespace Cloudflare {
  interface Env extends __SecretEnv {
    /** `wrangler types --strict-vars=false` widens this to string; narrow it. */
    DRIVE_MODE: "google" | "mock";
  }
}
interface Env extends __SecretEnv {
  DRIVE_MODE: "google" | "mock";
}
