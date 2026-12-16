-- gremion:phase expand
-- kernel-api chain, authz (usermgmt U1): derived rights are materialised by the database. A membership writes a
-- `membership_default` grant, a tenure writes a `seat_tenure` grant for the seat's conferred (office bundle) role;
-- both close their previous grant of the same origin in the same statement. Every writer, the PDP and the app's
-- can() therefore read one source, and a removal is effective on the very next request.
--
-- Timing (one fixed database time zone, the same clock as idt.is_live):
--  * valid_from  = the start date at 00:00;
--  * valid_until = (end + 1 day) at 00:00, where end is ended_on, else (tenure) planned_end_on + the seat's
--    grace_days, else (membership) valid_until, else open;
--  * "end now" (ended_at <= now(), the true date stored in ended_on / valid_until) closes the open grant and
--    inserts none; so does a row whose end date is already before today (a backfilled history row). A PLANNED end
--    (ended_at NULL), even on today's date, keeps the grant until (end + 1 day) 00:00.
--
-- Roles: elected_member and employee -> member; non_voting_helper -> helper; initiative_lead -> initiative_lead;
-- initiative_member -> member, except in a unit of kind `group`, where it is the group's own setting
-- (idt.org_unit.member_role_key, amendment A14): NULL = member, else member, helper, initiative_member, or an
-- active body-scope role owned by that group that is not privileged, carries no privileged capability and has the key
-- shape packages/rights accepts (isUnitMemberRoleKey: `cr_` plus 12 lower-case hex digits). Any other value, an office
-- bundle key (`ofc_...`) or a free-form key owned by the group included, raises unit_member_role_invalid
-- (check_violation): the setting never confers an admin or office role. A change of the
-- setting reaches the grants when the one writer touches the unit's membership rows (SET participation_kind =
-- participation_kind fires this trigger); ended rows get no grant back. The role row must exist: an unsynced
-- catalogue makes the insert fail loudly (foreign key), never silently skip the rights. A tenure that would grant a role
-- is held to the seat guard's rule (migration 0007): the seat's conferred role must be an active body role owned by the
-- seat's committee, else seat_bundle_invalid (check_violation) and no tenure is stored; a tenure that is already over
-- grants nothing and is not checked.
--
-- Ending a row is never refused because its role no longer qualifies (a role retired, unowned or moved since the row was
-- written). When the role check fails on an UPDATE that only ends or shortens the row, the previous grant stays closed
-- (it is closed first, as always), NO new grant is written and the function returns without raising. That is: the same
-- seat or unit, person, participation kind and start, a new effective end that is set, and an effective end not later
-- than the old one (NULL = open = later than any date; the effective end is the end date plus one day at 00:00, for a
-- tenure planned_end_on plus the seat's grace_days when ended_on is NULL, cut at ended_at when that is earlier). INSERT,
-- and any UPDATE that starts, moves or extends the row (including removing its end), still raises seat_bundle_invalid /
-- unit_member_role_invalid exactly as before. A row whose end is already past returns earlier and is never checked, so
-- correcting such a row to a still-past end is quiet; correcting it to run again is refused. A row that is only touched
-- (an UPDATE that names a column but leaves the end as it was) and already has an end therefore also closes its grant
-- without a replacement: the failure direction is "no rights", never "rights without a valid role".
-- SECURITY DEFINER with a pinned search_path, owned by the migrating role; the customer's RLS context of the
-- invoking transaction still applies to every row it writes. For that reason a membership or tenure write without
-- its customer's context (a hand-run statement as a superuser) is refused, INSERT and UPDATE alike: under FORCE RLS
-- the closing UPDATE would see no grant (the end would pass while the derived grant stayed active), and the seat
-- or unit lookup would see no row (a tenure would read as "the seat confers no role" and silently get no rights).
SET lock_timeout = '5s';

CREATE FUNCTION idt.derive_membership_grant() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = idt, pg_temp AS $$
DECLARE
  derived_role text;
  unit_kind    text;
  unit_setting text;
  end_date     date;
  grant_from   timestamptz;
  grant_until  timestamptz;
  old_until    timestamptz;
BEGIN
  IF idt.current_customer_id() IS DISTINCT FROM NEW.customer_id THEN
    RAISE EXCEPTION 'no customer context: the derived grant of a membership is closed under its customer''s context only' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE idt.authz_grant
     SET state = 'revoked', revoked_at = now(), revoked_by_kind = 'system', revoked_by = NULL,
         revoke_reason = 'origin_ended', updated_by_kind = 'system', updated_by = NULL
   WHERE origin_membership_id = NEW.membership_id AND state IN ('scheduled', 'active');

  IF NEW.ended_at IS NOT NULL AND NEW.ended_at <= now() THEN
    RETURN NULL;
  END IF;
  end_date := NEW.valid_until;
  IF end_date IS NOT NULL AND end_date < current_date THEN
    RETURN NULL;
  END IF;

  IF NEW.org_unit_id IS NOT NULL THEN
    SELECT u.kind_key, u.member_role_key INTO unit_kind, unit_setting FROM idt.org_unit AS u WHERE u.org_unit_id = NEW.org_unit_id;
  END IF;
  derived_role := CASE NEW.participation_kind
    WHEN 'elected_member' THEN 'member'
    WHEN 'employee' THEN 'member'
    WHEN 'non_voting_helper' THEN 'helper'
    WHEN 'initiative_lead' THEN 'initiative_lead'
    WHEN 'initiative_member' THEN CASE WHEN unit_kind = 'group' THEN coalesce(unit_setting, 'member') ELSE 'member' END
  END;
  grant_from := NEW.valid_from::timestamptz;
  grant_until := CASE WHEN end_date IS NULL THEN NULL ELSE (end_date + 1)::timestamptz END;
  IF NEW.ended_at IS NOT NULL AND (grant_until IS NULL OR NEW.ended_at < grant_until) THEN
    grant_until := NEW.ended_at;
  END IF;

  IF NEW.participation_kind = 'initiative_member' AND unit_kind = 'group' AND derived_role NOT IN ('member', 'helper', 'initiative_member')
     AND NOT EXISTS (
       SELECT 1 FROM idt.role AS r
        WHERE r.role_key = derived_role AND r.role_key ~ '^cr_[0-9a-f]{12}$'
          AND r.state = 'active' AND r.scope_level = 'body' AND r.origin = 'customer_defined'
          AND r.owner_org_unit_id = NEW.org_unit_id AND NOT r.privileged
          AND NOT EXISTS (SELECT 1 FROM idt.capability AS c WHERE c.capability_key = ANY (r.capability_keys) AND c.privileged)) THEN
    IF TG_OP = 'UPDATE' THEN
      IF OLD.person_id IS NOT DISTINCT FROM NEW.person_id AND OLD.org_unit_id IS NOT DISTINCT FROM NEW.org_unit_id
         AND OLD.participation_kind IS NOT DISTINCT FROM NEW.participation_kind AND OLD.valid_from IS NOT DISTINCT FROM NEW.valid_from
         AND grant_until IS NOT NULL THEN
        old_until := CASE WHEN OLD.valid_until IS NULL THEN NULL ELSE (OLD.valid_until + 1)::timestamptz END;
        IF OLD.ended_at IS NOT NULL AND (old_until IS NULL OR OLD.ended_at < old_until) THEN
          old_until := OLD.ended_at;
        END IF;
        IF old_until IS NULL OR grant_until <= old_until THEN
          RETURN NULL;
        END IF;
      END IF;
    END IF;
    RAISE EXCEPTION 'unit_member_role_invalid: % is not a member role this group may confer', derived_role USING ERRCODE = 'check_violation';
  END IF;

  INSERT INTO idt.authz_grant (grant_id, customer_id, body_id, subject_person_id, grant_kind, role_key, resource_kind, resource_id,
      valid_from, valid_until, granter_kind, granted_by, source, origin_membership_id, state,
      created_by_kind, created_by, updated_by_kind, updated_by)
  VALUES (uuidv7(), NEW.customer_id, NEW.body_id, NEW.person_id, 'role', derived_role,
      CASE WHEN NEW.org_unit_id IS NULL THEN NULL ELSE 'org_unit' END, NEW.org_unit_id,
      grant_from, grant_until, 'system', NULL, 'membership_default', NEW.membership_id,
      CASE WHEN grant_from <= now() THEN 'active' ELSE 'scheduled' END,
      'system', NULL, 'system', NULL);
  RETURN NULL;
END
$$;

CREATE FUNCTION idt.derive_tenure_grant() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = idt, pg_temp AS $$
DECLARE
  office_role  text;
  seat_unit    uuid;
  seat_grace   integer;
  end_date     date;
  grant_from   timestamptz;
  grant_until  timestamptz;
  old_end      date;
  old_until    timestamptz;
BEGIN
  IF idt.current_customer_id() IS DISTINCT FROM NEW.customer_id THEN
    RAISE EXCEPTION 'no customer context: the derived grant of a tenure is closed under its customer''s context only' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE idt.authz_grant
     SET state = 'revoked', revoked_at = now(), revoked_by_kind = 'system', revoked_by = NULL,
         revoke_reason = 'origin_ended', updated_by_kind = 'system', updated_by = NULL
   WHERE origin_tenure_id = NEW.tenure_id AND state IN ('scheduled', 'active');

  IF NEW.ended_at IS NOT NULL AND NEW.ended_at <= now() THEN
    RETURN NULL;
  END IF;
  SELECT s.conferred_role_key, s.org_unit_id, s.grace_days INTO office_role, seat_unit, seat_grace
    FROM idt.seat AS s WHERE s.seat_id = NEW.seat_id;
  IF office_role IS NULL THEN
    RETURN NULL;
  END IF;
  end_date := coalesce(NEW.ended_on, NEW.planned_end_on + seat_grace);
  IF end_date IS NOT NULL AND end_date < current_date THEN
    RETURN NULL;
  END IF;
  grant_from := NEW.starts_on::timestamptz;
  grant_until := CASE WHEN end_date IS NULL THEN NULL ELSE (end_date + 1)::timestamptz END;
  IF NEW.ended_at IS NOT NULL AND (grant_until IS NULL OR NEW.ended_at < grant_until) THEN
    grant_until := NEW.ended_at;
  END IF;

  IF NOT EXISTS (
       SELECT 1 FROM idt.role AS r
        WHERE r.role_key = office_role AND r.state = 'active' AND r.scope_level = 'body'
          AND r.owner_org_unit_id IS NOT NULL AND r.owner_org_unit_id = seat_unit) THEN
    IF TG_OP = 'UPDATE' THEN
      IF OLD.seat_id IS NOT DISTINCT FROM NEW.seat_id AND OLD.person_id IS NOT DISTINCT FROM NEW.person_id
         AND OLD.starts_on IS NOT DISTINCT FROM NEW.starts_on AND grant_until IS NOT NULL THEN
        old_end := coalesce(OLD.ended_on, OLD.planned_end_on + seat_grace);
        old_until := CASE WHEN old_end IS NULL THEN NULL ELSE (old_end + 1)::timestamptz END;
        IF OLD.ended_at IS NOT NULL AND (old_until IS NULL OR OLD.ended_at < old_until) THEN
          old_until := OLD.ended_at;
        END IF;
        IF old_until IS NULL OR grant_until <= old_until THEN
          RETURN NULL;
        END IF;
      END IF;
    END IF;
    RAISE EXCEPTION 'seat_bundle_invalid: % is not an active body role owned by the seat''s committee', office_role USING ERRCODE = 'check_violation';
  END IF;

  INSERT INTO idt.authz_grant (grant_id, customer_id, body_id, subject_person_id, grant_kind, role_key, resource_kind, resource_id,
      valid_from, valid_until, granter_kind, granted_by, source, origin_tenure_id, state,
      created_by_kind, created_by, updated_by_kind, updated_by)
  VALUES (uuidv7(), NEW.customer_id, NEW.body_id, NEW.person_id, 'role', office_role,
      CASE WHEN seat_unit IS NULL THEN NULL ELSE 'org_unit' END, seat_unit,
      grant_from, grant_until, 'system', NULL, 'seat_tenure', NEW.tenure_id,
      CASE WHEN grant_from <= now() THEN 'active' ELSE 'scheduled' END,
      'system', NULL, 'system', NULL);
  RETURN NULL;
END
$$;

CREATE TRIGGER membership_derive_grant_trg
  AFTER INSERT OR UPDATE OF valid_from, valid_until, ended_at, participation_kind, org_unit_id, person_id ON idt.membership
  FOR EACH ROW EXECUTE FUNCTION idt.derive_membership_grant();
CREATE TRIGGER tenure_derive_grant_trg
  AFTER INSERT OR UPDATE OF starts_on, planned_end_on, ended_on, ended_at, seat_id, person_id ON idt.tenure
  FOR EACH ROW EXECUTE FUNCTION idt.derive_tenure_grant();
