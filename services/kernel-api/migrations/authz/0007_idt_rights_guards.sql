-- gremion:phase expand
-- kernel-api chain, authz (usermgmt U1): the database-level rights guards. They hold for every writer (the
-- kernel API, the app's system writer, a backfill, a hand-run statement), so a route that forgets a check
-- still cannot hand out what the statute reserves.
--  * statute_bound capabilities (the four rights answered from the roster, never from a grant) cannot sit in
--    ANY role's capability_keys, vendor roles included, nor in a capability grant;
--  * a role owned by one committee is held for that committee only;
--  * an office bundle (a seat's conferred role) is an active, body-scoped role owned by the seat's committee;
--  * the membership-derived roles come from the roster (migration 0008), never from a customer-admin grant.
-- Refusals are check_violation (23514) carrying a stable token as the first word of the message:
-- statute_bound_refused, role_owner_scope, seat_bundle_invalid. The grant service maps 23514 to a clean error on the
-- issue and revoke paths; the mapping in the roster writers comes with the unit that owns them (U8).
-- seat_bundle_trg also fires when a seat moves to another committee, and the tenure trigger of migration 0008 applies the
-- same rule before it grants an office bundle. Re-deriving the grants of open tenures when a seat's role, committee or
-- grace period changes belongs to the seat writer (U4 role_in_use, U8).
-- The catalogue sync (U4) sets statute_bound and removes the four keys from the vendor `member` role.
SET lock_timeout = '5s';

ALTER TABLE idt.role ADD COLUMN owner_org_unit_id uuid;
ALTER TABLE idt.capability ADD COLUMN statute_bound boolean NOT NULL DEFAULT false;

CREATE FUNCTION idt.statute_bound_role_guard() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  hit text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.capability_keys IS NOT DISTINCT FROM OLD.capability_keys THEN
    RETURN NEW;
  END IF;
  SELECT c.capability_key INTO hit
    FROM idt.capability AS c
   WHERE c.statute_bound AND c.capability_key = ANY (NEW.capability_keys)
   ORDER BY c.capability_key LIMIT 1;
  IF hit IS NOT NULL THEN
    RAISE EXCEPTION 'statute_bound_refused: role % cannot carry %', NEW.role_key, hit USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE FUNCTION idt.statute_bound_grant_guard() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.grant_kind = 'capability' AND EXISTS (
       SELECT 1 FROM idt.capability AS c WHERE c.capability_key = NEW.capability_key AND c.statute_bound) THEN
    RAISE EXCEPTION 'statute_bound_refused: % is never granted', NEW.capability_key USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE FUNCTION idt.role_owner_guard() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  role_owner uuid;
BEGIN
  IF NEW.grant_kind = 'role' THEN
    SELECT r.owner_org_unit_id INTO role_owner FROM idt.role AS r WHERE r.role_key = NEW.role_key;
    IF role_owner IS NOT NULL AND (NEW.resource_kind IS DISTINCT FROM 'org_unit' OR NEW.resource_id IS DISTINCT FROM role_owner) THEN
      RAISE EXCEPTION 'role_owner_scope: role % is held for its own committee only', NEW.role_key USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

CREATE FUNCTION idt.membership_role_guard() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.grant_kind = 'role' AND NEW.source = 'customer_admin'
     AND NEW.role_key IN ('member', 'helper', 'initiative_member', 'initiative_lead') THEN
    RAISE EXCEPTION 'statute_bound_refused: role % comes from the roster only', NEW.role_key USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE FUNCTION idt.seat_bundle_guard() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.conferred_role_key IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM idt.role AS r
        WHERE r.role_key = NEW.conferred_role_key AND r.state = 'active' AND r.scope_level = 'body'
          AND r.owner_org_unit_id IS NOT NULL AND r.owner_org_unit_id = NEW.org_unit_id) THEN
    RAISE EXCEPTION 'seat_bundle_invalid: % is not an active body role owned by the seat''s committee', NEW.conferred_role_key
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER role_statute_bound_trg BEFORE INSERT OR UPDATE OF capability_keys ON idt.role
  FOR EACH ROW EXECUTE FUNCTION idt.statute_bound_role_guard();
CREATE TRIGGER authz_grant_statute_bound_trg BEFORE INSERT ON idt.authz_grant
  FOR EACH ROW EXECUTE FUNCTION idt.statute_bound_grant_guard();
CREATE TRIGGER authz_grant_role_owner_trg BEFORE INSERT ON idt.authz_grant
  FOR EACH ROW EXECUTE FUNCTION idt.role_owner_guard();
CREATE TRIGGER authz_grant_membership_role_trg BEFORE INSERT ON idt.authz_grant
  FOR EACH ROW EXECUTE FUNCTION idt.membership_role_guard();
CREATE TRIGGER seat_bundle_trg BEFORE INSERT OR UPDATE OF conferred_role_key, org_unit_id ON idt.seat
  FOR EACH ROW EXECUTE FUNCTION idt.seat_bundle_guard();
