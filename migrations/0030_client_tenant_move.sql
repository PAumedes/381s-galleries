-- T7.2c adversary: a client cannot move to another tenant while galleries of
-- its current tenant still point at it. 0029's galleries_client_tenant_* guard
-- the gallery side (a gallery cannot point at a client of another tenant); this
-- is the other side (the client row changes tenant under its galleries).
-- Hand-written: triggers are not modelled in the drizzle snapshot, so
-- 0030_snapshot.json is 0029's with a new id chained to it. 0020-0023 and 0029
-- are untouched.
CREATE TRIGGER `clients_tenant_move` BEFORE UPDATE OF `tenant_id` ON `clients`
WHEN NEW.`tenant_id` <> OLD.`tenant_id`
 AND EXISTS (SELECT 1 FROM `galleries` WHERE `client_id` = OLD.`id` AND `tenant_id` = OLD.`tenant_id`)
BEGIN
	SELECT RAISE(ABORT, 'client_tenant_in_use');
END;
