-- gremion:phase expand
-- 0068_rollout_and_shadow.sql
-- User management, wave 1: per-customer rollout flags, the shadow-check log, the roster
-- cutover run record, and the database fence that freezes the legacy roster tables once a
-- customer's roster lives in the kernel model (idt.*).
--
--   rollout_flag         key/value switches read by the app. `roster.source` (app | kernel) selects
--                        where the roster is read and written; `rights.mode.<module>` (shadow |
--                        decide) selects, per module, whether the new rights check only runs beside
--                        the old one or decides. No row = the default (`app`, `shadow`).
--   rights_shadow_log    one row per disagreement the shadow wrapper observes (site, right, old and
--                        new answer). Ids and keys only, never a name or an address.
--   roster_cutover_run   one row per roster cutover attempt (state, counts, report).
--   legacy_roster_freeze the last fence behind the app's flag cache. It reads rollout_flag
--                        UNCACHED on every write to the legacy roster tables and refuses with
--                        `roster_frozen` once `roster.source = 'kernel'`, so a stale cache can make
--                        a write fail loudly, never lose it. It first takes the SHARED form of the
--                        roster advisory lock (the key of roster/cutover-lock.ts, held to the end of
--                        the writer's transaction), so a write that is already in flight makes the
--                        cutover's exclusive lock wait for it, and a write that starts while the
--                        cutover holds the lock waits and then sees the flip: a writer that never
--                        asked for the lock (a stale process, an older colour) is fenced the same way.
--                        An UPDATE of org_units that changes none of the mirror columns is not a roster
--                        write and passes before any of this. Only a session that sets
--                        `gremion.roster_writer` passes: `erasure` and `rollback` on the four roster
--                        tables, `structure` and `rollback` on org_units (the anchor mirror columns,
--                        INSERT and DELETE included); `structure` also passes the DELETE that cascades
--                        from org_units onto the four tables (it runs inside the foreign-key trigger; a
--                        direct DELETE on the four tables is refused for it). Inert while the flag has no `kernel` row,
--                        which is every customer until its own cutover: the colour that is still
--                        serving traffic notices nothing.
--   scheduled_notifications.tenure_id
--                        the kernel-mode owner of a notification (a nullable column, no FK).
--                        role_assignment_id stays NOT NULL: dropping that constraint is a contract
--                        step (no dist tag exists yet), so tenure-only rows wait for the contract
--                        release; until then notification scheduling is not offered in kernel mode.
--
-- Tenant-local (db-per-tenant). No file-level BEGIN/COMMIT: the runner wraps each file.
-- Inverse (these statements, in this order; the integration test migration-inverse.integration.test.ts
-- reads them from here and runs them):
--   DROP TRIGGER legacy_roster_freeze ON org_unit_members;
--   DROP TRIGGER legacy_roster_freeze ON committee_roles;
--   DROP TRIGGER legacy_roster_freeze ON role_assignments;
--   DROP TRIGGER legacy_roster_freeze ON role_assignment_history;
--   DROP TRIGGER legacy_roster_freeze_insert_delete ON org_units;
--   DROP TRIGGER legacy_roster_freeze_mirror ON org_units;
--   DROP FUNCTION legacy_roster_freeze();
--   ALTER TABLE scheduled_notifications DROP COLUMN tenure_id;
--   DROP TABLE roster_cutover_run, rights_shadow_log, rollout_flag;
SET LOCAL lock_timeout = '5s';

CREATE TABLE rollout_flag (
  key    text PRIMARY KEY,
  value  text NOT NULL,
  set_by text,
  set_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rollout_flag_value_check CHECK (
    (key = 'roster.source' AND value IN ('app', 'kernel'))
    OR (key LIKE 'rights.mode.%' AND value IN ('shadow', 'decide'))
  )
);

CREATE TABLE rights_shadow_log (
  id         bigserial PRIMARY KEY,
  at         timestamptz NOT NULL DEFAULT now(),
  site       text NOT NULL,
  module     text NOT NULL,
  right_key  text NOT NULL,
  scope_kind text NOT NULL CHECK (scope_kind IN ('unit', 'customer')),
  user_id    uuid,
  old_allow  boolean NOT NULL,
  new_allow  boolean NOT NULL,
  -- which comparison produced the row: 'shadow' (a plain shadow check), or the wrapper modes that
  -- count separately (legacy_or_can, with_roster); the writer names it, no list is fixed here
  tag        text NOT NULL DEFAULT 'shadow'
);

CREATE INDEX rights_shadow_log_module_at_idx ON rights_shadow_log (module, at);

CREATE TABLE roster_cutover_run (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  state       text NOT NULL CHECK (state IN ('running', 'blocked', 'verified', 'flipped', 'rolled_back')),
  counts      jsonb,
  report      jsonb,
  started_by  text,
  started_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);

ALTER TABLE scheduled_notifications ADD COLUMN IF NOT EXISTS tenure_id uuid;

-- SECURITY DEFINER on purpose: a foreign-key cascade (org_units -> committee_roles and onward) runs its
-- actions, and the BEFORE DELETE triggers they fire, as the owner of the cascading table, while rollout_flag
-- belongs to whichever role applied this file. Those two roles differ on a customer database that was
-- provisioned before this file (the earlier tables belong to its owner role, this file is applied by the
-- app role), and the fence must read the flag whichever role the cascade runs as. The function reads one
-- table by a pinned search_path and takes no argument.
CREATE FUNCTION legacy_roster_freeze() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $body$
DECLARE
  writer text := coalesce(current_setting('gremion.roster_writer', true), '');
BEGIN
  -- the trigger fires for every column in an UPDATE's SET list, changed or not (the app's org-unit update
  -- always names `name`): an update that leaves the mirror columns as they were is not a roster write
  -- (nested on purpose: NEW.name must not be resolved for the tables that have no such column)
  IF TG_TABLE_NAME = 'org_units' AND TG_OP = 'UPDATE' THEN
    IF NEW.name IS NOT DISTINCT FROM OLD.name
       AND NEW.parent_id IS NOT DISTINCT FROM OLD.parent_id
       AND NEW.kind IS NOT DISTINCT FROM OLD.kind THEN
      RETURN NEW;
    END IF;
  END IF;
  -- the cutover holds the EXCLUSIVE form of this key for its flip; taking the shared form before the flag is
  -- read orders this write against it (READ COMMITTED: the SELECT below starts after the wait, so it sees the flip)
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('gremion:roster-cutover', 0));
  -- inert until this customer's roster has moved to the kernel model
  IF NOT EXISTS (SELECT 1 FROM rollout_flag WHERE key = 'roster.source' AND value = 'kernel') THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  IF writer = 'rollback' THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  IF TG_TABLE_NAME = 'org_units' THEN
    IF writer = 'structure' THEN
      RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
    END IF;
  ELSE
    -- the cascade from org_units runs inside the foreign-key trigger (depth 2); a direct DELETE is depth 1
    IF writer = 'erasure' OR (writer = 'structure' AND TG_OP = 'DELETE' AND pg_trigger_depth() > 1) THEN
      RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
    END IF;
  END IF;
  RAISE EXCEPTION 'roster_frozen'
    USING ERRCODE = '55000',
          DETAIL = format('%s on %s: the roster of this customer lives in the kernel model', TG_OP, TG_TABLE_NAME),
          HINT = 'write the roster through the kernel path';
END
$body$;

CREATE TRIGGER legacy_roster_freeze BEFORE INSERT OR UPDATE OR DELETE ON org_unit_members
  FOR EACH ROW EXECUTE FUNCTION legacy_roster_freeze();
CREATE TRIGGER legacy_roster_freeze BEFORE INSERT OR UPDATE OR DELETE ON committee_roles
  FOR EACH ROW EXECUTE FUNCTION legacy_roster_freeze();
CREATE TRIGGER legacy_roster_freeze BEFORE INSERT OR UPDATE OR DELETE ON role_assignments
  FOR EACH ROW EXECUTE FUNCTION legacy_roster_freeze();
CREATE TRIGGER legacy_roster_freeze BEFORE INSERT OR UPDATE OR DELETE ON role_assignment_history
  FOR EACH ROW EXECUTE FUNCTION legacy_roster_freeze();
-- the anchor row: its identity columns are an idt mirror once the roster moved (INSERT, DELETE, and UPDATE of those columns)
CREATE TRIGGER legacy_roster_freeze_insert_delete BEFORE INSERT OR DELETE ON org_units
  FOR EACH ROW EXECUTE FUNCTION legacy_roster_freeze();
CREATE TRIGGER legacy_roster_freeze_mirror BEFORE UPDATE OF name, parent_id, kind ON org_units
  FOR EACH ROW EXECUTE FUNCTION legacy_roster_freeze();
