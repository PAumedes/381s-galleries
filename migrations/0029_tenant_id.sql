-- Tenant ownership of every data table (T7.2a). Hand-written, as 0020-0028:
-- drizzle-kit does not model triggers or this rebuild; 0029_snapshot.json is
-- generated from schema.ts (drizzle-kit) and the drift test keeps it honest.
--
-- WHAT: `tenant_id text NOT NULL DEFAULT '<tenant #1>' REFERENCES tenants(id)`
-- on clients, galleries, delivery_rounds, photos, visitors, photo_versions,
-- favorites, photo_approvals, downloads, gallery_views, rate_limits, settings,
-- ignored_folders. The DEFAULT is TEMPORARY (T7.2z removes it): until the code
-- names its tenant on every insert (T7.2b..n), every row lands in tenant #1 and
-- the app behaves exactly as before. Exempt (platform): tenants, tenant_admins.
--
-- HOW (why a rebuild): SQLite refuses `ADD COLUMN ... REFERENCES tenants(id)`
-- with a non-NULL default on a table that has rows, and PK / unique / composite
-- FK changes need a rebuild anyway. `PRAGMA foreign_keys=OFF` is a no-op in D1
-- (it runs in a transaction), and DROP TABLE of a parent fires ON DELETE
-- CASCADE. So the migration never drops a table that still has children with
-- rows: (1) every trigger is dropped (they reference tables being rebuilt), (2)
-- every table is copied to `_bak_<table>`, (3) tables are dropped CHILDREN
-- FIRST (so no cascade or SET NULL can touch data), (4) recreated PARENTS
-- FIRST with the new keys and refilled from the copy with an explicit column
-- list (all existing columns, same order, tenant_id last = tenant #1 by the
-- DEFAULT), the copy dropped, (5) the triggers recreated. One transaction: a
-- failure leaves the old schema untouched. Take a `wrangler d1 export` first.
-- Atomicity of the remote apply is UNVERIFIED (wrangler sends the file plus the
-- d1_migrations insert as one query), so the migration starts with
-- `DROP TABLE IF EXISTS _bak_<t>` guards: a retry after a partial failure works
-- (a failure after the DROPs would leave the data only in `_bak_*`: restore with
-- Time Travel, see DEPLOY.md). WRITE COST: about 6 row-writes per photo row
-- (copy, refill, 3 indexes, ...) and 2-4 per row of the other tables, against
-- the Free plan limit of 100k row-writes per day for the whole account.
--
-- KEYS (parent targets of the composite FKs include tenant_id so a child can
-- never belong to another tenant than its gallery / photo / visitor / round):
--   galleries UNIQUE(tenant_id,id); photos UNIQUE(tenant_id,gallery_id,id);
--   visitors UNIQUE(tenant_id,gallery_id,id);
--   delivery_rounds UNIQUE(tenant_id,id,gallery_id)
--   (replace photos_gallery_id_id_unique, visitors_gallery_id_id_unique,
--   delivery_rounds_id_gallery_id_unique, which only served as FK targets).
-- Uniqueness per tenant: slugs (tenant_id, slug NOCASE) for galleries and
-- clients; settings / rate_limits PK (tenant_id, key); ignored_folders PK
-- (tenant_id, drive_folder_id). galleries.drive_folder_id stays GLOBALLY
-- unique on purpose: a Drive folder is bound once on the whole platform, so
-- two tenants can never serve the same folder. Ids (uuid) are global, so the
-- gallery-scoped unique indexes (photos set/base, rounds number) already
-- are per tenant. Temporary key-only indexes (`galleries_slug_nocase_idx`,
-- `clients_slug_nocase_idx`, `settings_key_idx`, `rate_limits_key_idx`) keep the
-- tenant-less lookups of the not-yet-migrated call sites off a table scan, as
-- the old single-column PK / unique index did (T7.2z drops them). The `settings`
-- and `rate_limits` ones are UNIQUE ON PURPOSE: migrations run BEFORE the new
-- Worker is deployed, so the OLD code (`ON CONFLICT(key)`) runs on this schema
-- for a while and needs a unique `key` target; the new code uses
-- `ON CONFLICT(tenant_id, key)`; both resolve. Consequence: until T7.2z a
-- settings / rate_limits key is globally unique. They MUST be dropped before a
-- second tenant exists.
-- tenant_id FKs are NO ACTION: a tenant with data cannot be deleted by accident
-- (T7.8 deletes explicitly).
--
-- TRIGGERS (rewritten per tenant; behaviour for one tenant is unchanged):
-- slug namespace compares within NEW.tenant_id; pin_epoch and round-unlink
-- filter by tenant_id; warm_idle / warm_stamp are written per NEW.tenant_id
-- (settings is keyed (tenant_id, key)); the cover triggers are unchanged
-- (photos of the same gallery imply the same tenant by the composite FK).
-- NEW: galleries_client_tenant_{insert,update} reject a client of another
-- tenant (a composite FK cannot be used: ON DELETE SET NULL would also null
-- tenant_id); a client id that does not exist still fails on the plain FK.
DROP TABLE IF EXISTS `_bak_clients`;
--> statement-breakpoint
DROP TABLE IF EXISTS `_bak_galleries`;
--> statement-breakpoint
DROP TABLE IF EXISTS `_bak_delivery_rounds`;
--> statement-breakpoint
DROP TABLE IF EXISTS `_bak_photos`;
--> statement-breakpoint
DROP TABLE IF EXISTS `_bak_visitors`;
--> statement-breakpoint
DROP TABLE IF EXISTS `_bak_photo_versions`;
--> statement-breakpoint
DROP TABLE IF EXISTS `_bak_favorites`;
--> statement-breakpoint
DROP TABLE IF EXISTS `_bak_photo_approvals`;
--> statement-breakpoint
DROP TABLE IF EXISTS `_bak_downloads`;
--> statement-breakpoint
DROP TABLE IF EXISTS `_bak_gallery_views`;
--> statement-breakpoint
DROP TABLE IF EXISTS `_bak_rate_limits`;
--> statement-breakpoint
DROP TABLE IF EXISTS `_bak_settings`;
--> statement-breakpoint
DROP TABLE IF EXISTS `_bak_ignored_folders`;
--> statement-breakpoint
DROP TRIGGER `clients_pin_epoch`;
--> statement-breakpoint
DROP TRIGGER `clients_slug_namespace_insert`;
--> statement-breakpoint
DROP TRIGGER `clients_slug_namespace_update`;
--> statement-breakpoint
DROP TRIGGER `delivery_rounds_unlink_versions`;
--> statement-breakpoint
DROP TRIGGER `galleries_cover_mobile_insert_check`;
--> statement-breakpoint
DROP TRIGGER `galleries_cover_mobile_update_check`;
--> statement-breakpoint
DROP TRIGGER `galleries_cover_photo_insert_check`;
--> statement-breakpoint
DROP TRIGGER `galleries_cover_photo_update_check`;
--> statement-breakpoint
DROP TRIGGER `galleries_slug_namespace_insert`;
--> statement-breakpoint
DROP TRIGGER `galleries_slug_namespace_update`;
--> statement-breakpoint
DROP TRIGGER `galleries_warm_mode`;
--> statement-breakpoint
DROP TRIGGER `photos_clear_cover_mobile_on_delete`;
--> statement-breakpoint
DROP TRIGGER `photos_clear_cover_mobile_on_move`;
--> statement-breakpoint
DROP TRIGGER `photos_clear_cover_on_delete`;
--> statement-breakpoint
DROP TRIGGER `photos_warm_insert`;
--> statement-breakpoint
DROP TRIGGER `photos_warm_invalidate`;
--> statement-breakpoint
CREATE TABLE `_bak_clients` AS SELECT * FROM `clients`;
--> statement-breakpoint
CREATE TABLE `_bak_galleries` AS SELECT * FROM `galleries`;
--> statement-breakpoint
CREATE TABLE `_bak_delivery_rounds` AS SELECT * FROM `delivery_rounds`;
--> statement-breakpoint
CREATE TABLE `_bak_photos` AS SELECT * FROM `photos`;
--> statement-breakpoint
CREATE TABLE `_bak_visitors` AS SELECT * FROM `visitors`;
--> statement-breakpoint
CREATE TABLE `_bak_photo_versions` AS SELECT * FROM `photo_versions`;
--> statement-breakpoint
CREATE TABLE `_bak_favorites` AS SELECT * FROM `favorites`;
--> statement-breakpoint
CREATE TABLE `_bak_photo_approvals` AS SELECT * FROM `photo_approvals`;
--> statement-breakpoint
CREATE TABLE `_bak_downloads` AS SELECT * FROM `downloads`;
--> statement-breakpoint
CREATE TABLE `_bak_gallery_views` AS SELECT * FROM `gallery_views`;
--> statement-breakpoint
CREATE TABLE `_bak_rate_limits` AS SELECT * FROM `rate_limits`;
--> statement-breakpoint
CREATE TABLE `_bak_settings` AS SELECT * FROM `settings`;
--> statement-breakpoint
CREATE TABLE `_bak_ignored_folders` AS SELECT * FROM `ignored_folders`;
--> statement-breakpoint
DROP TABLE `photo_approvals`;
--> statement-breakpoint
DROP TABLE `favorites`;
--> statement-breakpoint
DROP TABLE `photo_versions`;
--> statement-breakpoint
DROP TABLE `downloads`;
--> statement-breakpoint
DROP TABLE `gallery_views`;
--> statement-breakpoint
DROP TABLE `visitors`;
--> statement-breakpoint
DROP TABLE `photos`;
--> statement-breakpoint
DROP TABLE `delivery_rounds`;
--> statement-breakpoint
DROP TABLE `galleries`;
--> statement-breakpoint
DROP TABLE `clients`;
--> statement-breakpoint
DROP TABLE `rate_limits`;
--> statement-breakpoint
DROP TABLE `settings`;
--> statement-breakpoint
DROP TABLE `ignored_folders`;
--> statement-breakpoint
CREATE TABLE `clients` (
	`id` text PRIMARY KEY NOT NULL,
	`slug` text NOT NULL,
	`name` text NOT NULL,
	`default_mode` text DEFAULT 'proofing' NOT NULL,
	`default_show_on_home` integer DEFAULT false NOT NULL,
	`page_enabled` integer DEFAULT true NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')) NOT NULL,
	`pin_hash` text,
	`pin_epoch` integer DEFAULT 0 NOT NULL,
	`logo_type` text,
	`logo_v` text,
	`tenant_id` text DEFAULT '00000000-0000-4000-8000-000000000001' NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "clients_slug_check" CHECK(length("clients"."slug") BETWEEN 1 AND 60 AND "clients"."slug" NOT GLOB '*[^a-z0-9-]*' AND "clients"."slug" NOT GLOB '-*' AND "clients"."slug" NOT GLOB '*-' AND "clients"."slug" NOT GLOB '*--*'),
	CONSTRAINT "clients_name_check" CHECK(length("clients"."name") BETWEEN 1 AND 120),
	CONSTRAINT "clients_default_mode_check" CHECK("clients"."default_mode" IN ('proofing','delivery')),
	CONSTRAINT "clients_default_show_on_home_check" CHECK("clients"."default_show_on_home" IN (0,1)),
	CONSTRAINT "clients_page_enabled_check" CHECK("clients"."page_enabled" IN (0,1))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `clients_slug_nocase_unique` ON `clients` (`tenant_id`,"slug" COLLATE NOCASE);
--> statement-breakpoint
CREATE INDEX `clients_slug_nocase_idx` ON `clients` ("slug" COLLATE NOCASE);
--> statement-breakpoint
INSERT INTO `clients` (`id`, `slug`, `name`, `default_mode`, `default_show_on_home`, `page_enabled`, `created_at`, `pin_hash`, `pin_epoch`, `logo_type`, `logo_v`) SELECT `id`, `slug`, `name`, `default_mode`, `default_show_on_home`, `page_enabled`, `created_at`, `pin_hash`, `pin_epoch`, `logo_type`, `logo_v` FROM `_bak_clients`;
--> statement-breakpoint
DROP TABLE `_bak_clients`;
--> statement-breakpoint
CREATE TABLE `galleries` (
	`id` text PRIMARY KEY NOT NULL,
	`drive_folder_id` text NOT NULL,
	`slug` text NOT NULL,
	`title` text NOT NULL,
	`client_name` text,
	`event_date` text,
	`pin_hash` text,
	`expires_at` text,
	`status` text DEFAULT 'draft' NOT NULL,
	`cover_photo_id` text,
	`allow_highres` integer DEFAULT true NOT NULL,
	`allow_web` integer DEFAULT true NOT NULL,
	`allow_ig` integer DEFAULT true NOT NULL,
	`allow_bulk` integer DEFAULT true NOT NULL,
	`require_email` integer DEFAULT true NOT NULL,
	`use_watermark_preview` integer DEFAULT false NOT NULL,
	`drive_modified_at` text,
	`last_synced_at` text,
	`sync_issues_json` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')) NOT NULL,
	`folder_missing_since` text,
	`archived_prev_status` text,
	`archived_by_sync` integer DEFAULT false NOT NULL,
	`theme` text DEFAULT 'light' NOT NULL,
	`mode` text DEFAULT 'delivery' NOT NULL,
	`cover_focus_x` real,
	`cover_focus_y` real,
	`palette` text DEFAULT 'claro' NOT NULL,
	`cover_layout` text DEFAULT 'completa' NOT NULL,
	`grid_style` text DEFAULT 'filas' NOT NULL,
	`grid_gap` text DEFAULT 'normal' NOT NULL,
	`show_on_home` integer DEFAULT 0 NOT NULL,
	`cover_photo_id_mobile` text,
	`cover_focus_mobile_x` real,
	`cover_focus_mobile_y` real,
	`client_id` text REFERENCES clients(id) ON DELETE SET NULL,
	`versioning` integer DEFAULT 0 NOT NULL,
	`slideshow` integer DEFAULT 0 NOT NULL,
	`tenant_id` text DEFAULT '00000000-0000-4000-8000-000000000001' NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "galleries_slug_nonempty_check" CHECK(length("galleries"."slug") > 0),
	CONSTRAINT "galleries_allow_highres_bool_check" CHECK("galleries"."allow_highres" IN (0,1)),
	CONSTRAINT "galleries_allow_web_bool_check" CHECK("galleries"."allow_web" IN (0,1)),
	CONSTRAINT "galleries_allow_ig_bool_check" CHECK("galleries"."allow_ig" IN (0,1)),
	CONSTRAINT "galleries_allow_bulk_bool_check" CHECK("galleries"."allow_bulk" IN (0,1)),
	CONSTRAINT "galleries_require_email_bool_check" CHECK("galleries"."require_email" IN (0,1)),
	CONSTRAINT "galleries_use_watermark_preview_bool_check" CHECK("galleries"."use_watermark_preview" IN (0,1)),
	CONSTRAINT "galleries_versioning_bool_check" CHECK("galleries"."versioning" IN (0,1)),
	CONSTRAINT "galleries_slideshow_bool_check" CHECK("galleries"."slideshow" IN (0,1)),
	CONSTRAINT "galleries_mode_check" CHECK("galleries"."mode" IN ('proofing','delivery')),
	CONSTRAINT "galleries_status_check" CHECK("galleries"."status" IN ('draft','published','archived')),
	CONSTRAINT "galleries_palette_check" CHECK("galleries"."palette" IN ('claro','oscuro','arena','gris')),
	CONSTRAINT "galleries_cover_layout_check" CHECK("galleries"."cover_layout" IN ('completa','dividida','centrada','minima')),
	CONSTRAINT "galleries_grid_style_check" CHECK("galleries"."grid_style" IN ('filas','cuadricula','columnas')),
	CONSTRAINT "galleries_grid_gap_check" CHECK("galleries"."grid_gap" IN ('compacto','normal','amplio')),
	CONSTRAINT "galleries_show_on_home_check" CHECK("galleries"."show_on_home" IN (0,1)),
	CONSTRAINT "galleries_cover_focus_x_check" CHECK("galleries"."cover_focus_x" IS NULL OR ("galleries"."cover_focus_x" >= 0 AND "galleries"."cover_focus_x" <= 100)),
	CONSTRAINT "galleries_cover_focus_y_check" CHECK("galleries"."cover_focus_y" IS NULL OR ("galleries"."cover_focus_y" >= 0 AND "galleries"."cover_focus_y" <= 100)),
	CONSTRAINT "galleries_cover_focus_mobile_x_check" CHECK("galleries"."cover_focus_mobile_x" IS NULL OR ("galleries"."cover_focus_mobile_x" >= 0 AND "galleries"."cover_focus_mobile_x" <= 100)),
	CONSTRAINT "galleries_cover_focus_mobile_y_check" CHECK("galleries"."cover_focus_mobile_y" IS NULL OR ("galleries"."cover_focus_mobile_y" >= 0 AND "galleries"."cover_focus_mobile_y" <= 100))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `galleries_drive_folder_id_unique` ON `galleries` (`drive_folder_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `galleries_slug_nocase_unique` ON `galleries` (`tenant_id`,"slug" COLLATE NOCASE);
--> statement-breakpoint
CREATE INDEX `galleries_slug_nocase_idx` ON `galleries` ("slug" COLLATE NOCASE);
--> statement-breakpoint
CREATE UNIQUE INDEX `galleries_tenant_id_id_unique` ON `galleries` (`tenant_id`,`id`);
--> statement-breakpoint
CREATE INDEX `galleries_client_id_idx` ON `galleries` (`client_id`);
--> statement-breakpoint
INSERT INTO `galleries` (`id`, `drive_folder_id`, `slug`, `title`, `client_name`, `event_date`, `pin_hash`, `expires_at`, `status`, `cover_photo_id`, `allow_highres`, `allow_web`, `allow_ig`, `allow_bulk`, `require_email`, `use_watermark_preview`, `drive_modified_at`, `last_synced_at`, `sync_issues_json`, `created_at`, `folder_missing_since`, `archived_prev_status`, `archived_by_sync`, `theme`, `mode`, `cover_focus_x`, `cover_focus_y`, `palette`, `cover_layout`, `grid_style`, `grid_gap`, `show_on_home`, `cover_photo_id_mobile`, `cover_focus_mobile_x`, `cover_focus_mobile_y`, `client_id`, `versioning`, `slideshow`) SELECT `id`, `drive_folder_id`, `slug`, `title`, `client_name`, `event_date`, `pin_hash`, `expires_at`, `status`, `cover_photo_id`, `allow_highres`, `allow_web`, `allow_ig`, `allow_bulk`, `require_email`, `use_watermark_preview`, `drive_modified_at`, `last_synced_at`, `sync_issues_json`, `created_at`, `folder_missing_since`, `archived_prev_status`, `archived_by_sync`, `theme`, `mode`, `cover_focus_x`, `cover_focus_y`, `palette`, `cover_layout`, `grid_style`, `grid_gap`, `show_on_home`, `cover_photo_id_mobile`, `cover_focus_mobile_x`, `cover_focus_mobile_y`, `client_id`, `versioning`, `slideshow` FROM `_bak_galleries`;
--> statement-breakpoint
DROP TABLE `_bak_galleries`;
--> statement-breakpoint
CREATE TABLE `delivery_rounds` (
	`id` text PRIMARY KEY NOT NULL,
	`gallery_id` text NOT NULL,
	`number` integer NOT NULL,
	`name` text,
	`started_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')) NOT NULL,
	`folder_round` integer,
	`tenant_id` text DEFAULT '00000000-0000-4000-8000-000000000001' NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`tenant_id`,`gallery_id`) REFERENCES `galleries`(`tenant_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "delivery_rounds_folder_round_check" CHECK("delivery_rounds"."folder_round" IS NULL OR (typeof("delivery_rounds"."folder_round") = 'integer' AND "delivery_rounds"."folder_round" >= 1)),
	CONSTRAINT "delivery_rounds_number_check" CHECK(typeof("delivery_rounds"."number") = 'integer' AND "delivery_rounds"."number" >= 1),
	CONSTRAINT "delivery_rounds_name_check" CHECK("delivery_rounds"."name" IS NULL OR length("delivery_rounds"."name") BETWEEN 1 AND 120)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `delivery_rounds_gallery_number_unique` ON `delivery_rounds` (`gallery_id`,`number`);
--> statement-breakpoint
CREATE UNIQUE INDEX `delivery_rounds_gallery_folder_unique` ON `delivery_rounds` (`gallery_id`,`folder_round`);
--> statement-breakpoint
CREATE UNIQUE INDEX `delivery_rounds_tenant_id_gallery_id_unique` ON `delivery_rounds` (`tenant_id`,`id`,`gallery_id`);
--> statement-breakpoint
INSERT INTO `delivery_rounds` (`id`, `gallery_id`, `number`, `name`, `started_at`, `folder_round`) SELECT `id`, `gallery_id`, `number`, `name`, `started_at`, `folder_round` FROM `_bak_delivery_rounds`;
--> statement-breakpoint
DROP TABLE `_bak_delivery_rounds`;
--> statement-breakpoint
CREATE TABLE `photos` (
	`id` text PRIMARY KEY NOT NULL,
	`gallery_id` text NOT NULL,
	`set_name` text DEFAULT 'Highlights' NOT NULL,
	`base_name` text NOT NULL,
	`drive_highres_id` text NOT NULL,
	`drive_web_id` text,
	`drive_ig_id` text,
	`drive_thumb_id` text,
	`drive_wm_id` text,
	`highres_bytes` integer,
	`width` integer,
	`height` integer,
	`taken_at` text,
	`sort` integer DEFAULT 0 NOT NULL,
	`missing_since` text,
	`variant_versions` text,
	`cache_warm_key` text,
	`cache_expected_key` text,
	`cache_warm_fail_count` integer DEFAULT 0 NOT NULL,
	`cache_warm_retry_at` text,
	`drive_thumb_wm_id` text,
	`drive_tiff_id` text,
	`tenant_id` text DEFAULT '00000000-0000-4000-8000-000000000001' NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`tenant_id`,`gallery_id`) REFERENCES `galleries`(`tenant_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `photos_tenant_gallery_id_id_unique` ON `photos` (`tenant_id`,`gallery_id`,`id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `photos_gallery_set_base_unique` ON `photos` (`gallery_id`,`set_name`,`base_name`);
--> statement-breakpoint
CREATE INDEX `photos_gallery_set_sort_idx` ON `photos` (`gallery_id`,`set_name`,`sort`);
--> statement-breakpoint
INSERT INTO `photos` (`id`, `gallery_id`, `set_name`, `base_name`, `drive_highres_id`, `drive_web_id`, `drive_ig_id`, `drive_thumb_id`, `drive_wm_id`, `highres_bytes`, `width`, `height`, `taken_at`, `sort`, `missing_since`, `variant_versions`, `cache_warm_key`, `cache_expected_key`, `cache_warm_fail_count`, `cache_warm_retry_at`, `drive_thumb_wm_id`, `drive_tiff_id`) SELECT `id`, `gallery_id`, `set_name`, `base_name`, `drive_highres_id`, `drive_web_id`, `drive_ig_id`, `drive_thumb_id`, `drive_wm_id`, `highres_bytes`, `width`, `height`, `taken_at`, `sort`, `missing_since`, `variant_versions`, `cache_warm_key`, `cache_expected_key`, `cache_warm_fail_count`, `cache_warm_retry_at`, `drive_thumb_wm_id`, `drive_tiff_id` FROM `_bak_photos`;
--> statement-breakpoint
DROP TABLE `_bak_photos`;
--> statement-breakpoint
CREATE TABLE `visitors` (
	`id` text PRIMARY KEY NOT NULL,
	`gallery_id` text NOT NULL,
	`email` text NOT NULL,
	`name` text,
	`first_seen` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')) NOT NULL,
	`tenant_id` text DEFAULT '00000000-0000-4000-8000-000000000001' NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`tenant_id`,`gallery_id`) REFERENCES `galleries`(`tenant_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `visitors_tenant_gallery_id_id_unique` ON `visitors` (`tenant_id`,`gallery_id`,`id`);
--> statement-breakpoint
CREATE INDEX `visitors_gallery_email_nocase_idx` ON `visitors` (`gallery_id`,"email" COLLATE NOCASE);
--> statement-breakpoint
INSERT INTO `visitors` (`id`, `gallery_id`, `email`, `name`, `first_seen`) SELECT `id`, `gallery_id`, `email`, `name`, `first_seen` FROM `_bak_visitors`;
--> statement-breakpoint
DROP TABLE `_bak_visitors`;
--> statement-breakpoint
CREATE TABLE `photo_versions` (
	`photo_id` text NOT NULL,
	`gallery_id` text NOT NULL,
	`version` integer NOT NULL,
	`round_id` text,
	`drive_highres_id` text NOT NULL,
	`drive_web_id` text,
	`drive_ig_id` text,
	`drive_thumb_id` text,
	`drive_wm_id` text,
	`drive_thumb_wm_id` text,
	`drive_tiff_id` text,
	`highres_bytes` integer,
	`drive_versions` text,
	`width` integer,
	`height` integer,
	`first_seen_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')) NOT NULL,
	`tenant_id` text DEFAULT '00000000-0000-4000-8000-000000000001' NOT NULL,
	PRIMARY KEY(`photo_id`, `version`),
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`tenant_id`,`gallery_id`,`photo_id`) REFERENCES `photos`(`tenant_id`,`gallery_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`tenant_id`,`round_id`,`gallery_id`) REFERENCES `delivery_rounds`(`tenant_id`,`id`,`gallery_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "photo_versions_version_check" CHECK(typeof("photo_versions"."version") = 'integer' AND "photo_versions"."version" >= 1)
);
--> statement-breakpoint
CREATE INDEX `photo_versions_round_id_idx` ON `photo_versions` (`round_id`);
--> statement-breakpoint
INSERT INTO `photo_versions` (`photo_id`, `gallery_id`, `version`, `round_id`, `drive_highres_id`, `drive_web_id`, `drive_ig_id`, `drive_thumb_id`, `drive_wm_id`, `drive_thumb_wm_id`, `drive_tiff_id`, `highres_bytes`, `drive_versions`, `width`, `height`, `first_seen_at`) SELECT `photo_id`, `gallery_id`, `version`, `round_id`, `drive_highres_id`, `drive_web_id`, `drive_ig_id`, `drive_thumb_id`, `drive_wm_id`, `drive_thumb_wm_id`, `drive_tiff_id`, `highres_bytes`, `drive_versions`, `width`, `height`, `first_seen_at` FROM `_bak_photo_versions`;
--> statement-breakpoint
DROP TABLE `_bak_photo_versions`;
--> statement-breakpoint
CREATE TABLE `favorites` (
	`gallery_id` text NOT NULL,
	`visitor_id` text NOT NULL,
	`photo_id` text NOT NULL,
	`list_name` text DEFAULT 'Favoritos' NOT NULL,
	`comment` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')) NOT NULL,
	`tenant_id` text DEFAULT '00000000-0000-4000-8000-000000000001' NOT NULL,
	PRIMARY KEY(`visitor_id`, `photo_id`, `list_name`),
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`tenant_id`,`gallery_id`,`visitor_id`) REFERENCES `visitors`(`tenant_id`,`gallery_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`tenant_id`,`gallery_id`,`photo_id`) REFERENCES `photos`(`tenant_id`,`gallery_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `favorites_gallery_visitor_idx` ON `favorites` (`gallery_id`,`visitor_id`);
--> statement-breakpoint
INSERT INTO `favorites` (`gallery_id`, `visitor_id`, `photo_id`, `list_name`, `comment`, `created_at`) SELECT `gallery_id`, `visitor_id`, `photo_id`, `list_name`, `comment`, `created_at` FROM `_bak_favorites`;
--> statement-breakpoint
DROP TABLE `_bak_favorites`;
--> statement-breakpoint
CREATE TABLE `photo_approvals` (
	`gallery_id` text NOT NULL,
	`photo_id` text NOT NULL,
	`version` integer NOT NULL,
	`visitor_id` text NOT NULL,
	`approved_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')) NOT NULL,
	`tenant_id` text DEFAULT '00000000-0000-4000-8000-000000000001' NOT NULL,
	PRIMARY KEY(`photo_id`, `version`, `visitor_id`),
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`tenant_id`,`gallery_id`,`visitor_id`) REFERENCES `visitors`(`tenant_id`,`gallery_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`tenant_id`,`gallery_id`,`photo_id`) REFERENCES `photos`(`tenant_id`,`gallery_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`photo_id`,`version`) REFERENCES `photo_versions`(`photo_id`,`version`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "photo_approvals_version_check" CHECK(typeof("photo_approvals"."version") = 'integer' AND "photo_approvals"."version" >= 1)
);
--> statement-breakpoint
CREATE INDEX `photo_approvals_gallery_visitor_idx` ON `photo_approvals` (`gallery_id`,`visitor_id`);
--> statement-breakpoint
INSERT INTO `photo_approvals` (`gallery_id`, `photo_id`, `version`, `visitor_id`, `approved_at`) SELECT `gallery_id`, `photo_id`, `version`, `visitor_id`, `approved_at` FROM `_bak_photo_approvals`;
--> statement-breakpoint
DROP TABLE `_bak_photo_approvals`;
--> statement-breakpoint
CREATE TABLE `downloads` (
	`id` text PRIMARY KEY NOT NULL,
	`gallery_id` text NOT NULL,
	`photo_id` text,
	`visitor_id` text,
	`variant` text NOT NULL,
	`kind` text NOT NULL,
	`country` text,
	`ua` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')) NOT NULL,
	`token_id` text,
	`bulk_id` text,
	`bulk_scope` text,
	`ip_hash` text CHECK(`ip_hash` IS NULL OR length(`ip_hash`) <= 64), `region` text CHECK(`region` IS NULL OR length(`region`) <= 100), `city` text CHECK(`city` IS NULL OR length(`city`) <= 100), `continent` text CHECK(`continent` IS NULL OR length(`continent`) <= 2), `timezone` text CHECK(`timezone` IS NULL OR length(`timezone`) <= 64), `asn` integer CHECK(`asn` IS NULL OR (`asn` >= 0 AND `asn` <= 4294967295)), `as_org` text CHECK(`as_org` IS NULL OR length(`as_org`) <= 100), `lang` text CHECK(`lang` IS NULL OR length(`lang`) <= 35), `referrer_host` text CHECK(`referrer_host` IS NULL OR length(`referrer_host`) <= 253), `browser` text CHECK(`browser` IS NULL OR length(`browser`) <= 40), `browser_version` text CHECK(`browser_version` IS NULL OR length(`browser_version`) <= 10), `os` text CHECK(`os` IS NULL OR length(`os`) <= 40), `device` text CHECK(`device` IS NULL OR `device` IN ('mobile','tablet','desktop','bot','unknown')),
	`tenant_id` text DEFAULT '00000000-0000-4000-8000-000000000001' NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "downloads_variant_check" CHECK("downloads"."variant" IN ('highres','web','ig')),
	CONSTRAINT "downloads_kind_check" CHECK("downloads"."kind" IN ('single','bulk'))
);
--> statement-breakpoint
CREATE INDEX `downloads_gallery_created_idx` ON `downloads` (`gallery_id`,`created_at`);
--> statement-breakpoint
CREATE INDEX `downloads_gallery_bulk_idx` ON `downloads` (`gallery_id`,`bulk_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `downloads_token_id_idx` ON `downloads` (`token_id`);
--> statement-breakpoint
INSERT INTO `downloads` (`id`, `gallery_id`, `photo_id`, `visitor_id`, `variant`, `kind`, `country`, `ua`, `created_at`, `token_id`, `bulk_id`, `bulk_scope`, `ip_hash`, `region`, `city`, `continent`, `timezone`, `asn`, `as_org`, `lang`, `referrer_host`, `browser`, `browser_version`, `os`, `device`) SELECT `id`, `gallery_id`, `photo_id`, `visitor_id`, `variant`, `kind`, `country`, `ua`, `created_at`, `token_id`, `bulk_id`, `bulk_scope`, `ip_hash`, `region`, `city`, `continent`, `timezone`, `asn`, `as_org`, `lang`, `referrer_host`, `browser`, `browser_version`, `os`, `device` FROM `_bak_downloads`;
--> statement-breakpoint
DROP TABLE `_bak_downloads`;
--> statement-breakpoint
CREATE TABLE `gallery_views` (
	`gallery_id` text NOT NULL,
	`visitor_id` text,
	`country` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')) NOT NULL,
	`ip_hash` text, `region` text CHECK(`region` IS NULL OR length(`region`) <= 100), `city` text CHECK(`city` IS NULL OR length(`city`) <= 100), `continent` text CHECK(`continent` IS NULL OR length(`continent`) <= 2), `timezone` text CHECK(`timezone` IS NULL OR length(`timezone`) <= 64), `asn` integer CHECK(`asn` IS NULL OR (`asn` >= 0 AND `asn` <= 4294967295)), `as_org` text CHECK(`as_org` IS NULL OR length(`as_org`) <= 100), `lang` text CHECK(`lang` IS NULL OR length(`lang`) <= 35), `referrer_host` text CHECK(`referrer_host` IS NULL OR length(`referrer_host`) <= 253), `browser` text CHECK(`browser` IS NULL OR length(`browser`) <= 40), `browser_version` text CHECK(`browser_version` IS NULL OR length(`browser_version`) <= 10), `os` text CHECK(`os` IS NULL OR length(`os`) <= 40), `device` text CHECK(`device` IS NULL OR `device` IN ('mobile','tablet','desktop','bot','unknown')),
	`tenant_id` text DEFAULT '00000000-0000-4000-8000-000000000001' NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `gallery_views_gallery_created_idx` ON `gallery_views` (`gallery_id`,`created_at`);
--> statement-breakpoint
CREATE INDEX `gallery_views_dedupe_idx` ON `gallery_views` (`gallery_id`,`ip_hash`,`created_at`);
--> statement-breakpoint
INSERT INTO `gallery_views` (`gallery_id`, `visitor_id`, `country`, `created_at`, `ip_hash`, `region`, `city`, `continent`, `timezone`, `asn`, `as_org`, `lang`, `referrer_host`, `browser`, `browser_version`, `os`, `device`) SELECT `gallery_id`, `visitor_id`, `country`, `created_at`, `ip_hash`, `region`, `city`, `continent`, `timezone`, `asn`, `as_org`, `lang`, `referrer_host`, `browser`, `browser_version`, `os`, `device` FROM `_bak_gallery_views`;
--> statement-breakpoint
DROP TABLE `_bak_gallery_views`;
--> statement-breakpoint
CREATE TABLE `rate_limits` (
	`key` text NOT NULL,
	`count` integer DEFAULT 0 NOT NULL,
	`window_start` text NOT NULL,
	`tenant_id` text DEFAULT '00000000-0000-4000-8000-000000000001' NOT NULL,
	PRIMARY KEY(`tenant_id`, `key`),
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `rate_limits_key_idx` ON `rate_limits` (`key`);
--> statement-breakpoint
INSERT INTO `rate_limits` (`key`, `count`, `window_start`) SELECT `key`, `count`, `window_start` FROM `_bak_rate_limits`;
--> statement-breakpoint
DROP TABLE `_bak_rate_limits`;
--> statement-breakpoint
CREATE TABLE `settings` (
	`key` text NOT NULL,
	`value` text NOT NULL,
	`tenant_id` text DEFAULT '00000000-0000-4000-8000-000000000001' NOT NULL,
	PRIMARY KEY(`tenant_id`, `key`),
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `settings_key_idx` ON `settings` (`key`);
--> statement-breakpoint
INSERT INTO `settings` (`key`, `value`) SELECT `key`, `value` FROM `_bak_settings`;
--> statement-breakpoint
DROP TABLE `_bak_settings`;
--> statement-breakpoint
CREATE TABLE `ignored_folders` (
	`drive_folder_id` text NOT NULL,
	`deleted_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')) NOT NULL,
	`tenant_id` text DEFAULT '00000000-0000-4000-8000-000000000001' NOT NULL,
	PRIMARY KEY(`tenant_id`, `drive_folder_id`),
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `ignored_folders` (`drive_folder_id`, `deleted_at`) SELECT `drive_folder_id`, `deleted_at` FROM `_bak_ignored_folders`;
--> statement-breakpoint
DROP TABLE `_bak_ignored_folders`;
--> statement-breakpoint
CREATE TRIGGER `clients_slug_namespace_insert` BEFORE INSERT ON `clients`
WHEN EXISTS (SELECT 1 FROM `galleries` WHERE `tenant_id` = NEW.`tenant_id` AND `slug` = NEW.`slug` COLLATE NOCASE)
BEGIN
	SELECT RAISE(ABORT, 'slug_taken');
END;
--> statement-breakpoint
CREATE TRIGGER `clients_slug_namespace_update` BEFORE UPDATE OF `slug`, `tenant_id` ON `clients`
WHEN EXISTS (SELECT 1 FROM `galleries` WHERE `tenant_id` = NEW.`tenant_id` AND `slug` = NEW.`slug` COLLATE NOCASE)
BEGIN
	SELECT RAISE(ABORT, 'slug_taken');
END;
--> statement-breakpoint
CREATE TRIGGER `galleries_slug_namespace_insert` BEFORE INSERT ON `galleries`
WHEN EXISTS (SELECT 1 FROM `clients` WHERE `tenant_id` = NEW.`tenant_id` AND `slug` = NEW.`slug` COLLATE NOCASE)
BEGIN
	SELECT RAISE(ABORT, 'slug_taken');
END;
--> statement-breakpoint
CREATE TRIGGER `galleries_slug_namespace_update` BEFORE UPDATE OF `slug`, `tenant_id` ON `galleries`
WHEN EXISTS (SELECT 1 FROM `clients` WHERE `tenant_id` = NEW.`tenant_id` AND `slug` = NEW.`slug` COLLATE NOCASE)
BEGIN
	SELECT RAISE(ABORT, 'slug_taken');
END;
--> statement-breakpoint
CREATE TRIGGER `galleries_client_tenant_insert` BEFORE INSERT ON `galleries`
WHEN NEW.`client_id` IS NOT NULL
 AND EXISTS (SELECT 1 FROM `clients` WHERE `id` = NEW.`client_id` AND `tenant_id` <> NEW.`tenant_id`)
BEGIN
	SELECT RAISE(ABORT, 'client_tenant_mismatch');
END;
--> statement-breakpoint
CREATE TRIGGER `galleries_client_tenant_update` BEFORE UPDATE OF `client_id`, `tenant_id` ON `galleries`
WHEN NEW.`client_id` IS NOT NULL
 AND EXISTS (SELECT 1 FROM `clients` WHERE `id` = NEW.`client_id` AND `tenant_id` <> NEW.`tenant_id`)
BEGIN
	SELECT RAISE(ABORT, 'client_tenant_mismatch');
END;
--> statement-breakpoint
CREATE TRIGGER `clients_pin_epoch` AFTER UPDATE OF `pin_hash` ON `clients`
WHEN OLD.`pin_hash` IS NOT NEW.`pin_hash`
BEGIN
	UPDATE `clients` SET `pin_epoch` = `pin_epoch` + 1 WHERE `id` = NEW.`id` AND `tenant_id` = NEW.`tenant_id`;
END;
--> statement-breakpoint
CREATE TRIGGER `delivery_rounds_unlink_versions` BEFORE DELETE ON `delivery_rounds`
BEGIN
	UPDATE `photo_versions` SET `round_id` = NULL WHERE `round_id` = OLD.`id` AND `tenant_id` = OLD.`tenant_id`;
END;
--> statement-breakpoint
CREATE TRIGGER `galleries_cover_photo_insert_check` BEFORE INSERT ON `galleries`
WHEN NEW.`cover_photo_id` IS NOT NULL
 AND NOT EXISTS (SELECT 1 FROM `photos` WHERE `id` = NEW.`cover_photo_id` AND `gallery_id` = NEW.`id`)
BEGIN
	SELECT RAISE(ABORT, 'cover_photo_id must reference a photo of the same gallery');
END;
--> statement-breakpoint
CREATE TRIGGER `galleries_cover_photo_update_check` BEFORE UPDATE OF `cover_photo_id` ON `galleries`
WHEN NEW.`cover_photo_id` IS NOT NULL
 AND NOT EXISTS (SELECT 1 FROM `photos` WHERE `id` = NEW.`cover_photo_id` AND `gallery_id` = NEW.`id`)
BEGIN
	SELECT RAISE(ABORT, 'cover_photo_id must reference a photo of the same gallery');
END;
--> statement-breakpoint
CREATE TRIGGER `galleries_cover_mobile_insert_check` BEFORE INSERT ON `galleries`
WHEN NEW.`cover_photo_id_mobile` IS NOT NULL
 AND NOT EXISTS (SELECT 1 FROM `photos` WHERE `id` = NEW.`cover_photo_id_mobile` AND `gallery_id` = NEW.`id`)
BEGIN
	SELECT RAISE(ABORT, 'cover_photo_id_mobile must reference a photo of the same gallery');
END;
--> statement-breakpoint
CREATE TRIGGER `galleries_cover_mobile_update_check` BEFORE UPDATE OF `cover_photo_id_mobile` ON `galleries`
WHEN NEW.`cover_photo_id_mobile` IS NOT NULL
 AND NOT EXISTS (SELECT 1 FROM `photos` WHERE `id` = NEW.`cover_photo_id_mobile` AND `gallery_id` = NEW.`id`)
BEGIN
	SELECT RAISE(ABORT, 'cover_photo_id_mobile must reference a photo of the same gallery');
END;
--> statement-breakpoint
CREATE TRIGGER `photos_clear_cover_on_delete` AFTER DELETE ON `photos`
BEGIN
	UPDATE `galleries` SET `cover_photo_id` = NULL WHERE `id` = OLD.`gallery_id` AND `cover_photo_id` = OLD.`id`;
END;
--> statement-breakpoint
CREATE TRIGGER `photos_clear_cover_mobile_on_delete` AFTER DELETE ON `photos`
BEGIN
	UPDATE `galleries` SET `cover_photo_id_mobile` = NULL, `cover_focus_mobile_x` = NULL, `cover_focus_mobile_y` = NULL
	WHERE `id` = OLD.`gallery_id` AND `cover_photo_id_mobile` = OLD.`id`;
END;
--> statement-breakpoint
CREATE TRIGGER `photos_clear_cover_mobile_on_move` AFTER UPDATE OF `gallery_id` ON `photos`
WHEN OLD.`gallery_id` <> NEW.`gallery_id`
BEGIN
	UPDATE `galleries` SET `cover_photo_id_mobile` = NULL, `cover_focus_mobile_x` = NULL, `cover_focus_mobile_y` = NULL
	WHERE `id` = OLD.`gallery_id` AND `cover_photo_id_mobile` = OLD.`id`;
END;
--> statement-breakpoint
CREATE TRIGGER `photos_warm_invalidate` AFTER UPDATE OF `drive_highres_id`, `drive_web_id`, `drive_ig_id`, `drive_thumb_id`, `drive_wm_id`, `drive_thumb_wm_id`, `variant_versions` ON `photos`
WHEN OLD.`drive_highres_id` IS NOT NEW.`drive_highres_id` OR OLD.`drive_web_id` IS NOT NEW.`drive_web_id` OR OLD.`drive_ig_id` IS NOT NEW.`drive_ig_id` OR OLD.`drive_thumb_id` IS NOT NEW.`drive_thumb_id` OR OLD.`drive_wm_id` IS NOT NEW.`drive_wm_id` OR OLD.`drive_thumb_wm_id` IS NOT NEW.`drive_thumb_wm_id` OR OLD.`variant_versions` IS NOT NEW.`variant_versions`
BEGIN
  UPDATE `photos` SET `cache_expected_key` = NULL, `cache_warm_fail_count` = 0, `cache_warm_retry_at` = NULL WHERE `id` = NEW.`id`;
  DELETE FROM `settings` WHERE `tenant_id` = NEW.`tenant_id` AND `key` = 'warm_idle';
  INSERT INTO `settings` (`tenant_id`, `key`, `value`) VALUES (NEW.`tenant_id`, 'warm_stamp', lower(hex(randomblob(8)))) ON CONFLICT(`tenant_id`, `key`) DO UPDATE SET `value` = excluded.`value`;
END;
--> statement-breakpoint
CREATE TRIGGER `photos_warm_insert` AFTER INSERT ON `photos`
BEGIN
  DELETE FROM `settings` WHERE `tenant_id` = NEW.`tenant_id` AND `key` = 'warm_idle';
  INSERT INTO `settings` (`tenant_id`, `key`, `value`) VALUES (NEW.`tenant_id`, 'warm_stamp', lower(hex(randomblob(8)))) ON CONFLICT(`tenant_id`, `key`) DO UPDATE SET `value` = excluded.`value`;
END;
--> statement-breakpoint
CREATE TRIGGER `galleries_warm_mode` AFTER UPDATE OF `mode` ON `galleries`
WHEN OLD.`mode` IS NOT NEW.`mode`
BEGIN
  UPDATE `photos` SET `cache_expected_key` = NULL, `cache_warm_fail_count` = 0, `cache_warm_retry_at` = NULL WHERE `gallery_id` = NEW.`id`;
  DELETE FROM `settings` WHERE `tenant_id` = NEW.`tenant_id` AND `key` = 'warm_idle';
  INSERT INTO `settings` (`tenant_id`, `key`, `value`) VALUES (NEW.`tenant_id`, 'warm_stamp', lower(hex(randomblob(8)))) ON CONFLICT(`tenant_id`, `key`) DO UPDATE SET `value` = excluded.`value`;
END;
