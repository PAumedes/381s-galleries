-- Tenancy base (T7.1). Hand-written, as 0020-0027: two NEW tables, no existing
-- table is touched, so every trigger of 0000-0027 (slug namespace, pin_epoch,
-- cover, warm_stamp) is untouched; the snapshot 0028_snapshot.json is kept
-- consistent with schema.ts by hand (drizzle drift test: no new migration).
-- `tenant_id` on the existing tables comes in T7.2.
-- Tenant #1 is the existing studio: fixed id, placeholder subdomain 'studio'
-- (UPDATE it before opening the base domain: `UPDATE tenants SET subdomain =
-- '<yours>' WHERE id = '00000000-0000-4000-8000-000000000001'`), name and
-- timezone = the wrangler.jsonc defaults (STUDIO_NAME, TIMEZONE; the admin
-- setup name override lives in `settings`, not copied here), custom_host = the
-- PUBLIC_ORIGIN host of wrangler.jsonc (a fork with another PUBLIC_ORIGIN
-- UPDATEs it; test/migration-0028.test.ts pins seed = config). No secret and no
-- admin email is copied: `tenant_admins` starts empty (T7.4 adds the check).
-- The subdomain CHECK also rejects NUL bytes (length()/GLOB stop at NUL) and
-- the reserved subdomains (list = RESERVED_SUBDOMAINS in app/lib/constants.ts,
-- kept in sync by test/migration-0028.test.ts); custom_host rejects NUL too.
CREATE TABLE `tenant_admins` (
	`email` text NOT NULL,
	`tenant_id` text NOT NULL,
	PRIMARY KEY(`email`, `tenant_id`),
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "tenant_admins_email_check" CHECK(length("tenant_admins"."email") BETWEEN 1 AND 254 AND "tenant_admins"."email" = lower("tenant_admins"."email"))
);
--> statement-breakpoint
CREATE TABLE `tenants` (
	`id` text PRIMARY KEY NOT NULL,
	`subdomain` text NOT NULL,
	`name` text NOT NULL,
	`timezone` text NOT NULL,
	`locale` text NOT NULL,
	`max_galleries` integer,
	`custom_host` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')) NOT NULL,
	CONSTRAINT "tenants_subdomain_check" CHECK(length("tenants"."subdomain") BETWEEN 1 AND 32 AND "tenants"."subdomain" NOT GLOB '*[^a-z0-9-]*' AND "tenants"."subdomain" NOT GLOB '-*' AND "tenants"."subdomain" NOT GLOB '*-' AND instr("tenants"."subdomain", char(0)) = 0 AND "tenants"."subdomain" NOT IN ('www','admin','api','app','mail','static','img','dl','assets','brand')),
	CONSTRAINT "tenants_name_check" CHECK(length("tenants"."name") BETWEEN 1 AND 120),
	CONSTRAINT "tenants_timezone_check" CHECK(length("tenants"."timezone") BETWEEN 1 AND 64),
	CONSTRAINT "tenants_locale_check" CHECK("tenants"."locale" IN ('es','en')),
	CONSTRAINT "tenants_max_galleries_check" CHECK("tenants"."max_galleries" IS NULL OR (typeof("tenants"."max_galleries") = 'integer' AND "tenants"."max_galleries" >= 0)),
	CONSTRAINT "tenants_custom_host_check" CHECK("tenants"."custom_host" IS NULL OR (length("tenants"."custom_host") BETWEEN 1 AND 253 AND "tenants"."custom_host" NOT GLOB '*[^a-z0-9.-]*' AND "tenants"."custom_host" NOT GLOB '.*' AND "tenants"."custom_host" NOT GLOB '*.' AND instr("tenants"."custom_host", char(0)) = 0))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `tenants_subdomain_unique` ON `tenants` (`subdomain`);--> statement-breakpoint
CREATE UNIQUE INDEX `tenants_custom_host_unique` ON `tenants` (`custom_host`);
--> statement-breakpoint
INSERT INTO `tenants` (`id`, `subdomain`, `name`, `timezone`, `locale`, `max_galleries`, `custom_host`) VALUES ('00000000-0000-4000-8000-000000000001', 'studio', '381 Studios', 'America/Argentina/Buenos_Aires', 'es', NULL, 'gallery.381studios.ar');
