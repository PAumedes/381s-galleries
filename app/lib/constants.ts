/**
 * Literal lists shared by the client, the server and the schema. One
 * definition each; no server-only imports (this file ships to the browser).
 */

/** Sizes served at `/img/:photoId/:variant` (and cached in R2 under `<id>/<variant>`). */
export const IMAGE_VARIANTS = ["thumb", "view-sm", "view-lg"] as const;
export type ImageVariant = (typeof IMAGE_VARIANTS)[number];

/** Sizes a client can download (the Capture One recipes: high-res, web, Instagram). */
export const DOWNLOAD_SIZES = ["highres", "web", "ig"] as const;
export type DownloadSize = (typeof DOWNLOAD_SIZES)[number];

/** Proofing (Prueba): watermarked, no downloads. Delivery (Entrega): clean, downloads per flags. */
export const GALLERY_MODES = ["proofing", "delivery"] as const;
export type GalleryMode = (typeof GALLERY_MODES)[number];

export const GALLERY_STATUSES = ["draft", "published", "archived"] as const;
export type GalleryStatus = (typeof GALLERY_STATUSES)[number];

/** UI languages a tenant can be set to (T7.1; used by the CHECK on `tenants.locale`). */
export const TENANT_LOCALES = ["es", "en"] as const;
export type TenantLocale = (typeof TENANT_LOCALES)[number];

/**
 * Subdomains that never map to a tenant (T7.1): platform names plus the
 * path-like gallery slugs that make sense as a host. One definition: the
 * `tenants.subdomain` CHECK (schema.ts, migration 0028) and the Host resolver
 * both use it; test/migration-0028.test.ts fails if the SQL list diverges.
 */
export const RESERVED_SUBDOMAINS: readonly string[] = [
  "www",
  "admin",
  "api",
  "app",
  "mail",
  "static",
  "img",
  "dl",
  "assets",
  "brand",
];

/**
 * Tenant #1: the existing studio (fixed id, seeded by migration 0028). Also the
 * TEMPORARY column DEFAULT of every `tenant_id` (migration 0029) until T7.2z
 * makes every insert name its tenant.
 */
export const TENANT_1_ID = "00000000-0000-4000-8000-000000000001";
