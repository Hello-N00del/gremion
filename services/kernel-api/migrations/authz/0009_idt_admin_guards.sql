-- gremion:phase expand
-- kernel-api chain, authz (usermgmt U1): guards on grant rows. First, the last council admin cannot be removed. A customer always keeps at
-- least one live, active council_admin in its verwaltung body, or nobody could place the next one. Only a
-- customer-wide grant (no resource) counts: a council_admin that names one unit is not customer-wide authority
-- (the PDP and the granter check ignore it), so it neither keeps an admin in place nor is itself guarded.
--  * a grant of council_admin in the verwaltung moving to `revoked` is refused when no other live grant of an
--    ACTIVE person remains, for every reason except origin_ended and module_disabled (so manual, person_disabled
--    and erasure all raise); expiry by valid_until is the sweep's `expired` and never raises;
--  * a person moving to `disabled` or `erased` is refused under the same condition.
-- Both checks take one advisory lock first, so two concurrent removals of the last two admins serialise and the
-- second sees the first. Refusal: check_violation, message token last_council_admin.
--
-- Second, a derived grant (source membership_default or seat_tenure) belongs to the roster row it came from:
--  * moving it to `revoked` with reason `manual` is refused (check_violation, message token derived_grant_manual_revoke).
--    The derive triggers of 0008 only look at OPEN grants and the roster writer always names both dates, so a manual
--    revoke would be undone silently by the next, unrelated correction of the membership or tenure. The way to take the
--    right away is to end the membership or tenure (origin_ended). A disabled person is no longer
--    admitted by the decision point, although the derived grant row itself stays open.
SET lock_timeout = '5s';

CREATE FUNCTION idt.other_live_council_admin(excluded_grant uuid, excluded_person uuid) RETURNS boolean
  LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1
      FROM idt.authz_grant AS g
      JOIN idt.body AS b ON b.body_id = g.body_id AND b.kind_key = 'verwaltung'
      JOIN idt.person AS p ON p.person_id = g.subject_person_id AND p.account_state = 'active'
     WHERE g.grant_kind = 'role' AND g.role_key = 'council_admin' AND g.resource_id IS NULL
       AND g.state IN ('scheduled', 'active')
       AND g.valid_from <= now() AND (g.valid_until IS NULL OR g.valid_until > now())
       AND g.grant_id IS DISTINCT FROM excluded_grant
       AND g.subject_person_id IS DISTINCT FROM excluded_person)
$$;

CREATE FUNCTION idt.last_council_admin_grant_guard() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.state = 'revoked' AND OLD.state IN ('scheduled', 'active') AND OLD.source IN ('membership_default', 'seat_tenure')
     AND NEW.revoke_reason = 'manual' THEN
    RAISE EXCEPTION 'derived_grant_manual_revoke: a derived grant follows its membership or tenure; end that instead' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.state = 'revoked' AND OLD.state IN ('scheduled', 'active')
     AND OLD.grant_kind = 'role' AND OLD.role_key = 'council_admin' AND OLD.resource_id IS NULL
     AND NEW.revoke_reason NOT IN ('origin_ended', 'module_disabled')
     AND EXISTS (SELECT 1 FROM idt.body AS b WHERE b.body_id = OLD.body_id AND b.kind_key = 'verwaltung') THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('idt.council_admin', 0));
    -- any other live grant of an active person keeps a council admin in place (also a second grant of the same person)
    IF NOT idt.other_live_council_admin(OLD.grant_id, NULL) THEN
      RAISE EXCEPTION 'last_council_admin: the last council admin of the customer cannot be revoked' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

CREATE FUNCTION idt.last_council_admin_person_guard() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.account_state IN ('disabled', 'erased') AND OLD.account_state NOT IN ('disabled', 'erased') AND EXISTS (
       SELECT 1
         FROM idt.authz_grant AS g
         JOIN idt.body AS b ON b.body_id = g.body_id AND b.kind_key = 'verwaltung'
        WHERE g.subject_person_id = OLD.person_id AND g.grant_kind = 'role' AND g.role_key = 'council_admin' AND g.resource_id IS NULL
          AND g.state IN ('scheduled', 'active')
          AND g.valid_from <= now() AND (g.valid_until IS NULL OR g.valid_until > now())) THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('idt.council_admin', 0));
    IF NOT idt.other_live_council_admin(NULL, OLD.person_id) THEN
      RAISE EXCEPTION 'last_council_admin: the last council admin of the customer cannot be disabled or erased' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER authz_grant_last_council_admin_trg BEFORE UPDATE ON idt.authz_grant
  FOR EACH ROW EXECUTE FUNCTION idt.last_council_admin_grant_guard();
CREATE TRIGGER person_last_council_admin_trg BEFORE UPDATE OF account_state ON idt.person
  FOR EACH ROW EXECUTE FUNCTION idt.last_council_admin_person_guard();
