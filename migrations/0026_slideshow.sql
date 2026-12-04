-- Per-gallery slideshow option (T6.60). Hand-written, as 0020-0025: a plain
-- ADD COLUMN, so no table is rebuilt and every trigger of 0000-0025 is
-- untouched; the snapshot 0026_snapshot.json is kept consistent with schema.ts.
-- 0 = off (default), 1 = visitors get a "Presentacion" button that opens the
-- lightbox as an auto-advancing slideshow. Same 0/1 CHECK as `versioning`.
ALTER TABLE `galleries` ADD `slideshow` integer DEFAULT 0 NOT NULL CONSTRAINT `galleries_slideshow_bool_check` CHECK(`slideshow` IN (0,1));
