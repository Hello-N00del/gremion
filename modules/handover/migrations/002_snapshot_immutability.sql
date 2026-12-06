-- gremion:phase expand
-- modules/handover/migrations/002_snapshot_immutability.sql
--
-- A signed snapshot never changes, except through three functions that each do ONE thing:
--   handover_finalize_snapshot                  sets the audit anchor once (null -> value)
--   handover_redact_value                       nulls one field's value and salt, records the redaction
--   handover_pseudonymise_redaction_actor       replaces a user id in the redaction log (person erasure)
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
-- REVOKEs privileges from the app role AND the owner role. The two owner-run functions above need the
-- owner to keep UPDATE on these tables, and a REVOKE cannot tell an owner running a definer function
-- from an owner at a prompt. The triggers are the guard instead.
--
-- The functions pin search_path (pg_temp last) and name every object schema-qualified, and EXECUTE is
-- revoked from PUBLIC. The app role may not exist yet in a bare database (a test database); in a
-- lifecycle database it was created before the migrations ran, so its grants are conditional.

CREATE OR REPLACE FUNCTION public.handover_snapshot_guard() RETURNS trigger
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

DROP TRIGGER IF EXISTS handover_snapshot_guard ON public.handover_snapshot;
CREATE TRIGGER handover_snapshot_guard BEFORE UPDATE OR DELETE ON public.handover_snapshot
  FOR EACH ROW EXECUTE FUNCTION public.handover_snapshot_guard();

DROP TRIGGER IF EXISTS handover_snapshot_value_guard ON public.handover_snapshot_value;
CREATE TRIGGER handover_snapshot_value_guard BEFORE UPDATE OR DELETE ON public.handover_snapshot_value
  FOR EACH ROW EXECUTE FUNCTION public.handover_snapshot_guard();

DROP TRIGGER IF EXISTS handover_snapshot_redaction_guard ON public.handover_snapshot_redaction;
CREATE TRIGGER handover_snapshot_redaction_guard BEFORE UPDATE OR DELETE ON public.handover_snapshot_redaction
  FOR EACH ROW EXECUTE FUNCTION public.handover_snapshot_guard();

-- The one allowed change to handover_snapshot: the audit anchor, from null to a value, once. The same
-- values again are a no-op (a retry after a crash between the audit write and this call); other values
-- raise audit_mismatch. payload, content_hash and event_id are never touched.
CREATE OR REPLACE FUNCTION public.handover_finalize_snapshot(p_snapshot_id uuid, p_audit_log_id bigint, p_audit_row_hash text)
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
CREATE OR REPLACE FUNCTION public.handover_redact_value(p_snapshot_id uuid, p_path text, p_reason text, p_actor text)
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
-- their id is replaced by a pseudonym. Only handover_snapshot_redaction.actor changes. Returns how many
-- rows were replaced.
CREATE OR REPLACE FUNCTION public.handover_pseudonymise_redaction_actor(p_old_actor text, p_pseudonym text)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
  n bigint;
BEGIN
  IF p_old_actor IS NULL OR p_old_actor = '' OR p_pseudonym IS NULL OR p_pseudonym = '' OR p_old_actor = p_pseudonym THEN
    RAISE EXCEPTION 'pseudonym_arguments_invalid';
  END IF;
  UPDATE public.handover_snapshot_redaction SET actor = p_pseudonym WHERE actor = p_old_actor;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$fn$;

REVOKE ALL ON FUNCTION public.handover_finalize_snapshot(uuid, bigint, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.handover_redact_value(uuid, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.handover_pseudonymise_redaction_actor(text, text) FROM PUBLIC;
REVOKE UPDATE, DELETE ON TABLE public.handover_snapshot, public.handover_snapshot_value, public.handover_snapshot_redaction FROM PUBLIC;

DO $grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'm_handover_app') THEN
    REVOKE UPDATE, DELETE ON TABLE public.handover_snapshot, public.handover_snapshot_value, public.handover_snapshot_redaction FROM m_handover_app;
    GRANT EXECUTE ON FUNCTION public.handover_finalize_snapshot(uuid, bigint, text) TO m_handover_app;
    GRANT EXECUTE ON FUNCTION public.handover_redact_value(uuid, text, text, text) TO m_handover_app;
    GRANT EXECUTE ON FUNCTION public.handover_pseudonymise_redaction_actor(text, text) TO m_handover_app;
  END IF;
END
$grants$;
