-- Admin "show the current PIN": an encrypted copy next to the hash, for display
-- only (verification still uses pin_hash). Hand-written as 0028-0031;
-- 0032_snapshot.json is 0031's plus these columns (drift test). Additive and
-- nullable, so the code live during the deploy keeps working; existing PINs
-- have no copy until they are set again.
ALTER TABLE `galleries` ADD `pin_enc` text;
--> statement-breakpoint
ALTER TABLE `clients` ADD `pin_enc` text;
