-- gremion:phase expand
-- gremion:manual-dump pg_dump -Fc of the customer's handover database before a hand upgrade (docs/runbooks/tenant-lifecycle.md)
-- modules/handover/migrations/002_snapshot_immutability.sql
--
-- The sealed snapshot: three tables created and sealed in this one file, so that none of them is ever
-- visible unsealed. A signed snapshot never changes, and nothing is added to it afterwards, except
-- through three functions that each do ONE thing:
--   handover_finalize_snapshot                  sets the audit anchor once (null -> value)
--   handover_redact_value                       nulls one field's value and salt, records the redaction
--   handover_pseudonymise_redaction_actor       replaces a user id in the redaction log (person erasure)
-- plus one read helper, handover_snapshot_seal_lock, that the insert guard uses to take the seal race-free.
--
-- HOW THE GUARD WORKS (and why it is not a privilege):
-- The tables belong to the role that runs the migrations (m_handover in a lifecycle database: the
-- lifecycle runs them as the module's owner role). BEFORE UPDATE OR DELETE triggers on the three
-- snapshot tables raise handover_snapshot_immutable unless current_user IS the table owner, and a
-- DELETE on handover_snapshot raises for everyone, the owner included. The three functions are
-- SECURITY DEFINER and owned by that same role, so inside them current_user is the owner and the
-- trigger lets exactly their statements through. There is no session variable, setting or flag
-- anywhere that switches the guard off: the only way past it is to BE the owner, which the app role
-- is not (it is not a member of the owner role and cannot SET ROLE to it).
--
-- WHY THE TRIGGER, NOT THE PRIVILEGES: the REVOKE below removes UPDATE and DELETE from the app role,
-- but the lifecycle grants the app role SELECT, INSERT, UPDATE and DELETE on ALL tables again after
-- every migration run (grantAppPrivileges in packages/tenant-store/src/lifecycle/enable.ts). The
-- REVOKE therefore only holds between this migration and the next grant; the owner check in the
-- trigger holds in both states, and test/snapshot-immutability.integration.test.ts proves it in the
-- lifecycle state (blanket grant in place).
--
-- WHY THESE TABLES ARE NOT IN APPEND_ONLY_TABLES (lifecycle/audit-append-only.ts): that mechanism
-- REVOKEs privileges from the app role AND the owner role. The owner-run functions below need the
-- owner to keep UPDATE on these tables, and a REVOKE cannot tell an owner running a definer function
-- from an owner at a prompt. The triggers are the guard instead.
--
-- Inserts are guarded too, for every role but the owner: a snapshot row is inserted without its audit
-- anchor (only handover_finalize_snapshot sets it), no value row is added to a snapshot that is already
-- finalized, and a redaction row exists only through handover_redact_value. Without these a sealed
-- record could be extended or its audit trail forged by plain INSERTs, which the UPDATE and DELETE
-- triggers do not see. (A restore is a full pg_restore run as the owner: it loads the data before it
-- creates the triggers, and the owner is let through either way, so it is not in the way.)
--
-- The functions pin search_path (pg_temp last) and name every object schema-qualified, and EXECUTE is
-- revoked from PUBLIC. The role m_handover_app must exist when this file runs: the lifecycle creates
-- both module roles before it migrates (ensureModuleRoles, step 5 of enableModule), and a database
-- migrated without it (a bare test database) has to create the role first. The GRANT and REVOKE at the
-- end are deliberately unconditional: a missing role fails the whole file loudly and rolls it back, never
-- a silent skip that would leave the functions callable by nobody. (A conditional grant would need a DO
-- block, which the expand-contract lint refuses and does not let a waiver cover.)
--
-- The foreign keys are RESTRICT, never CASCADE: deleting a track or an event cannot take a sealed
-- record with it.

SET LOCAL lock_timeout = '5s';

-- The sealed snapshot. payload holds the document structure with a per-field commitment only; the
-- field values live in handover_snapshot_value so that erasure can remove a value and leave the
-- commitment. audit_log_id and audit_row_hash anchor the snapshot in the kernel's audit chain and are
-- set once, by handover_finalize_snapshot; finalized_at says they are.
CREATE TABLE handover_snapshot (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id        UUID NOT NULL UNIQUE REFERENCES handover_event(id) ON DELETE RESTRICT,
  payload         JSONB NOT NULL,
  content_hash    TEXT NOT NULL,
  audit_log_id    BIGINT,
  audit_row_hash  TEXT,
  finalized_at    TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT handover_snapshot_audit_all_or_none CHECK (
    (audit_log_id IS NULL) = (audit_row_hash IS NULL) AND (audit_log_id IS NULL) = (finalized_at IS NULL)
  )
);

CREATE TABLE handover_snapshot_value (
  snapshot_id  UUID NOT NULL REFERENCES handover_snapshot(id) ON DELETE RESTRICT,
  path         TEXT NOT NULL,
  value        TEXT,
  salt         TEXT,
  PRIMARY KEY (snapshot_id, path)
);

CREATE TABLE handover_snapshot_redaction (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  snapshot_id  UUID NOT NULL REFERENCES handover_snapshot(id) ON DELETE RESTRICT,
  path         TEXT NOT NULL,
  reason       TEXT NOT NULL,
  actor        TEXT NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_handover_redaction_snapshot ON handover_snapshot_redaction (snapshot_id);

CREATE FUNCTION public.handover_snapshot_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $fn$
BEGIN
  IF TG_OP = 'DELETE' AND TG_TABLE_NAME = 'handover_snapshot' THEN
    RAISE EXCEPTION 'handover_snapshot_immutable' USING DETAIL = 'a snapshot row is never deleted';
  END IF;
  IF pg_catalog.pg_get_userbyid((SELECT c.relowner FROM pg_catalog.pg_class c WHERE c.oid = TG_RELID)) IS DISTINCT FROM current_user THEN
    RAISE EXCEPTION 'handover_snapshot_immutable' USING DETAIL = TG_TABLE_NAME || ' is sealed';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END
$fn$;

CREATE TRIGGER handover_snapshot_guard BEFORE UPDATE OR DELETE ON public.handover_snapshot
  FOR EACH ROW EXECUTE FUNCTION public.handover_snapshot_guard();

CREATE TRIGGER handover_snapshot_value_guard BEFORE UPDATE OR DELETE ON public.handover_snapshot_value
  FOR EACH ROW EXECUTE FUNCTION public.handover_snapshot_guard();

CREATE TRIGGER handover_snapshot_redaction_guard BEFORE UPDATE OR DELETE ON public.handover_snapshot_redaction
  FOR EACH ROW EXECUTE FUNCTION public.handover_snapshot_guard();

-- Reads finalized_at of a snapshot under a row share lock. The lock is what makes the seal race-free: a
-- value insert that starts while handover_finalize_snapshot is still uncommitted waits for it on this
-- row, then sees the committed finalized_at and is refused; an insert that got the lock first makes the
-- finalize wait until the insert has committed. SELECT ... FOR SHARE needs UPDATE privilege, which the
-- app role does not hold, so the read is a definer function owned by the migrating role.
CREATE FUNCTION public.handover_snapshot_seal_lock(p_snapshot_id uuid) RETURNS timestamptz
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
  SELECT s.finalized_at FROM public.handover_snapshot s WHERE s.id = p_snapshot_id FOR SHARE
$fn$;

-- The insert side of the seal. Same owner test as above: the owner (and with it the three functions) is
-- let through, every other role is held to the rules in the header.
CREATE FUNCTION public.handover_snapshot_insert_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
  sealed timestamptz;
BEGIN
  IF pg_catalog.pg_get_userbyid((SELECT c.relowner FROM pg_catalog.pg_class c WHERE c.oid = TG_RELID)) IS NOT DISTINCT FROM current_user THEN
    RETURN NEW;
  END IF;
  IF TG_TABLE_NAME = 'handover_snapshot' THEN
    IF NEW.audit_log_id IS NOT NULL OR NEW.audit_row_hash IS NOT NULL OR NEW.finalized_at IS NOT NULL THEN
      RAISE EXCEPTION 'handover_snapshot_immutable' USING DETAIL = 'a snapshot is inserted without its audit anchor';
    END IF;
  ELSIF TG_TABLE_NAME = 'handover_snapshot_value' THEN
    sealed := public.handover_snapshot_seal_lock(NEW.snapshot_id);
    IF sealed IS NOT NULL THEN
      RAISE EXCEPTION 'handover_snapshot_immutable' USING DETAIL = 'a finalized snapshot takes no further values';
    END IF;
  ELSE
    RAISE EXCEPTION 'handover_snapshot_immutable' USING DETAIL = 'a redaction is recorded by handover_redact_value only';
  END IF;
  RETURN NEW;
END
$fn$;

CREATE TRIGGER handover_snapshot_insert_guard BEFORE INSERT ON public.handover_snapshot
  FOR EACH ROW EXECUTE FUNCTION public.handover_snapshot_insert_guard();

CREATE TRIGGER handover_snapshot_value_insert_guard BEFORE INSERT ON public.handover_snapshot_value
  FOR EACH ROW EXECUTE FUNCTION public.handover_snapshot_insert_guard();

CREATE TRIGGER handover_snapshot_redaction_insert_guard BEFORE INSERT ON public.handover_snapshot_redaction
  FOR EACH ROW EXECUTE FUNCTION public.handover_snapshot_insert_guard();

-- The one allowed change to handover_snapshot: the audit anchor, from null to a value, once. The same
-- values again are a no-op (a retry after a crash between the audit write and this call); other values
-- raise audit_mismatch. payload, content_hash and event_id are never touched.
CREATE FUNCTION public.handover_finalize_snapshot(p_snapshot_id uuid, p_audit_log_id bigint, p_audit_row_hash text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
  cur public.handover_snapshot%ROWTYPE;
BEGIN
  IF p_audit_log_id IS NULL OR p_audit_row_hash IS NULL OR p_audit_row_hash = '' THEN
    RAISE EXCEPTION 'audit_values_required';
  END IF;
  SELECT * INTO cur FROM public.handover_snapshot WHERE id = p_snapshot_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'snapshot_not_found';
  END IF;
  IF cur.finalized_at IS NULL THEN
    UPDATE public.handover_snapshot
       SET audit_log_id = p_audit_log_id, audit_row_hash = p_audit_row_hash, finalized_at = pg_catalog.now()
     WHERE id = p_snapshot_id;
    RETURN;
  END IF;
  IF cur.audit_log_id = p_audit_log_id AND cur.audit_row_hash = p_audit_row_hash THEN
    RETURN;
  END IF;
  RAISE EXCEPTION 'audit_mismatch';
END
$fn$;

-- Erasure of one field: value and salt go to null for that path, the commitment in the snapshot's
-- payload stays, and one redaction row records who and why. A repeat for an already redacted path
-- changes nothing and adds no row.
CREATE FUNCTION public.handover_redact_value(p_snapshot_id uuid, p_path text, p_reason text, p_actor text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
  cur public.handover_snapshot_value%ROWTYPE;
BEGIN
  IF p_reason IS NULL OR p_reason = '' THEN
    RAISE EXCEPTION 'redaction_reason_required';
  END IF;
  IF p_actor IS NULL OR p_actor = '' THEN
    RAISE EXCEPTION 'redaction_actor_required';
  END IF;
  SELECT * INTO cur FROM public.handover_snapshot_value WHERE snapshot_id = p_snapshot_id AND path = p_path FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'snapshot_value_not_found';
  END IF;
  IF cur.value IS NULL AND cur.salt IS NULL AND EXISTS (
    SELECT 1 FROM public.handover_snapshot_redaction r WHERE r.snapshot_id = p_snapshot_id AND r.path = p_path
  ) THEN
    RETURN;
  END IF;
  UPDATE public.handover_snapshot_value SET value = NULL, salt = NULL WHERE snapshot_id = p_snapshot_id AND path = p_path;
  INSERT INTO public.handover_snapshot_redaction (snapshot_id, path, reason, actor) VALUES (p_snapshot_id, p_path, p_reason, p_actor);
END
$fn$;

-- Person erasure: the redaction log names the user who asked for a redaction; when that user is erased
-- their id is replaced by a pseudonym of the form erased-<id>, never by another user's id. Only handover_snapshot_redaction.actor changes. Returns how many
-- rows were replaced.
CREATE FUNCTION public.handover_pseudonymise_redaction_actor(p_old_actor text, p_pseudonym text)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
  n bigint;
BEGIN
  IF p_old_actor IS NULL OR p_old_actor = '' OR p_old_actor LIKE 'erased-%'
     OR p_pseudonym IS NULL OR p_pseudonym !~ '^erased-[0-9A-Za-z-]+$' THEN
    RAISE EXCEPTION 'pseudonym_arguments_invalid';
  END IF;
  UPDATE public.handover_snapshot_redaction SET actor = p_pseudonym WHERE actor = p_old_actor;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$fn$;

REVOKE ALL ON FUNCTION public.handover_snapshot_seal_lock(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.handover_finalize_snapshot(uuid, bigint, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.handover_redact_value(uuid, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.handover_pseudonymise_redaction_actor(text, text) FROM PUBLIC;
REVOKE UPDATE, DELETE ON TABLE public.handover_snapshot, public.handover_snapshot_value, public.handover_snapshot_redaction FROM PUBLIC;
REVOKE UPDATE, DELETE ON TABLE public.handover_snapshot, public.handover_snapshot_value, public.handover_snapshot_redaction FROM m_handover_app;

GRANT EXECUTE ON FUNCTION public.handover_snapshot_seal_lock(uuid) TO m_handover_app;
GRANT EXECUTE ON FUNCTION public.handover_finalize_snapshot(uuid, bigint, text) TO m_handover_app;
GRANT EXECUTE ON FUNCTION public.handover_redact_value(uuid, text, text, text) TO m_handover_app;
GRANT EXECUTE ON FUNCTION public.handover_pseudonymise_redaction_actor(text, text) TO m_handover_app;
