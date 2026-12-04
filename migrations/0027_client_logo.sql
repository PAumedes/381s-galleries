-- One optional logo per client (T6.61). Hand-written, as 0020-0025: two nullable
-- columns on `clients`, no table is rebuilt, so every trigger of 0000-0025
-- (slug namespace, clients_pin_epoch, cover) is untouched; the snapshot
-- 0027_snapshot.json is kept consistent with schema.ts by hand.
-- `logo_type` is the validated content type, `logo_v` a random 16-hex token
-- made on every upload: it names the R2 object (`brand/client-logo-<id>-<v>`)
-- and is the unguessable part of the public URL. Both NULL = no logo.
-- Deleting the client deletes the row; the object is deleted by deleteClient.
ALTER TABLE `clients` ADD `logo_type` text;
--> statement-breakpoint
ALTER TABLE `clients` ADD `logo_v` text;
