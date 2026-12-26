-- gremion:phase expand
-- 0075_portal_resolutions_and_internal_minutes.sql
-- Resolutions on the public portal, the internal mark of a resolution, and the internal
-- part of the minutes.
--
--   protocol_internal                the internal part of the minutes, plain text, at most one
--                                    row per protocol. The portal role has no grant on it.
--   protocol_resolutions.internal    true: the resolution is not for the public portal.
--   portal_resolutions               the resolutions the portal shows: a released copy, one row
--                                    per resolution. The app adds and removes rows. The table
--                                    starts empty.
--
-- portal_resolutions.standing says where a resolution stands today. The app writes it:
--   as_voted     nothing happened since the vote
--   open_again   an objection was upheld, the body votes on it again
--   confirmed, added_to, replaced, dropped   outcome of the new vote
-- standing_by names the resolution that decided it, revisits the earlier resolution this one
-- takes up, revisit_kind how (confirms, replaces, adds). Both pointers name a released row;
-- they are emptied when that row goes. A pointer can name a row the portal role cannot read (see
-- below): a reader joins it and shows only what the join returns. There is no CHECK on the two word columns: an expand
-- file cannot drop one again.
--
-- A trigger accepts a row, or a change of a copied column, only as a true copy of a
-- resolution that is not internal and whose minutes are published. It does not fire for
-- standing and the pointers, nor for the ON DELETE SET NULL of the pointers.
--
-- A later change of the resolution is met at read time: the portal role gets a row only while
-- its source is not internal and the copied columns still equal it. The database hides such a
-- row and does not delete it; it shows again when the source is as it was released. The
-- trigger reads without a lock, so it can accept a release beside an uncommitted change; the
-- same check hides that row once the change is committed.
--
-- portal_resolution_shown() takes an id and answers yes or no: yes only for a released row the
-- portal shows (published minutes, a unit with visibility = 'all_members', a source that is
-- public and unchanged). It is SECURITY DEFINER because the portal role has no grant on
-- protocol_resolutions. The portal role has EXECUTE by a grant of its own; PUBLIC keeps it by
-- default (an expand file cannot REVOKE): the answer says nothing the portal does not show.
--
-- Rights: the portal role reads the columns named at the end, on rows of published minutes of
-- units with visibility = 'all_members' (the conditions of 0071), and whose source is still
-- public and unchanged. The policy names the first two itself too, so that it also follows what
-- the role may read of protocols and org_units. Every other role passes the second policy, as
-- in 0071.
--
-- Order of the statements: protocols is locked before protocol_resolutions, the order in which
-- the app writes the two when it publishes.
--
-- Existing resolutions get internal = false and no released row. No person ids.
-- Tenant-local (db-per-tenant). No file-level BEGIN/COMMIT: the runner wraps each file.
-- Inverse:
--   DROP TABLE portal_resolutions;
--   DROP FUNCTION portal_resolutions_guard();
--   DROP FUNCTION portal_resolution_shown(uuid);
--   ALTER TABLE protocol_resolutions DROP COLUMN internal;
--   DROP TABLE protocol_internal;
SET LOCAL lock_timeout = '5s';

CREATE TABLE protocol_internal (
  protocol_id   uuid PRIMARY KEY REFERENCES protocols(id) ON DELETE CASCADE,
  internal_text text NOT NULL,
  updated_at    timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE protocol_resolutions
  ADD COLUMN internal boolean NOT NULL DEFAULT false;

CREATE TABLE portal_resolutions (
  resolution_id uuid PRIMARY KEY REFERENCES protocol_resolutions(id) ON DELETE CASCADE,
  protocol_id   uuid NOT NULL REFERENCES protocols(id) ON DELETE CASCADE,
  sequence_nr   integer NOT NULL,
  number        text,
  text          text NOT NULL,
  result        text NOT NULL,
  standing      text NOT NULL DEFAULT 'as_voted',
  standing_by   uuid REFERENCES portal_resolutions(resolution_id) ON DELETE SET NULL,
  revisits      uuid REFERENCES portal_resolutions(resolution_id) ON DELETE SET NULL,
  revisit_kind  text,
  released_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX portal_resolutions_protocol_idx ON portal_resolutions (protocol_id);
CREATE INDEX portal_resolutions_standing_by_idx ON portal_resolutions (standing_by) WHERE standing_by IS NOT NULL;
CREATE INDEX portal_resolutions_revisits_idx ON portal_resolutions (revisits) WHERE revisits IS NOT NULL;

CREATE FUNCTION portal_resolutions_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM public.protocol_resolutions r
      JOIN public.protocols p ON p.id = r.protocol_id
     WHERE r.id = NEW.resolution_id
       AND r.protocol_id = NEW.protocol_id
       AND NOT r.internal
       AND p.status = 'published'
       AND r.sequence_nr = NEW.sequence_nr
       AND r.global_nr IS NOT DISTINCT FROM NEW.number
       AND r.text = NEW.text
       AND r.result = NEW.result
  ) THEN
    RAISE EXCEPTION 'portal_resolutions: not a true copy of a public resolution of published minutes'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER portal_resolutions_guard_trg
  BEFORE INSERT OR UPDATE OF resolution_id, protocol_id, sequence_nr, number, text, result
  ON portal_resolutions
  FOR EACH ROW EXECUTE FUNCTION portal_resolutions_guard();

CREATE FUNCTION portal_resolution_shown(released uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.portal_resolutions c
      JOIN public.protocol_resolutions r ON r.id = c.resolution_id
      JOIN public.protocols p ON p.id = c.protocol_id
      JOIN public.org_units u ON u.id = p.committee_id
     WHERE c.resolution_id = released
       AND p.status = 'published'
       AND u.visibility = 'all_members'
       AND NOT r.internal
       AND r.protocol_id = c.protocol_id
       AND r.sequence_nr = c.sequence_nr
       AND r.global_nr IS NOT DISTINCT FROM c.number
       AND r.text = c.text
       AND r.result = c.result
  )
$$;
GRANT EXECUTE ON FUNCTION portal_resolution_shown(uuid) TO gremion_public_reader;

ALTER TABLE protocol_internal ENABLE ROW LEVEL SECURITY;

CREATE POLICY protocol_internal_other_roles ON protocol_internal
  FOR ALL TO PUBLIC
  USING (current_user <> 'gremion_public_reader')
  WITH CHECK (current_user <> 'gremion_public_reader');

ALTER TABLE portal_resolutions ENABLE ROW LEVEL SECURITY;

CREATE POLICY portal_resolutions_public_portal ON portal_resolutions
  FOR SELECT TO gremion_public_reader
  USING (
    EXISTS (
      SELECT 1 FROM protocols p
        JOIN org_units u ON u.id = p.committee_id
       WHERE p.id = portal_resolutions.protocol_id
         AND p.status = 'published'
         AND u.visibility = 'all_members'
    )
    AND portal_resolution_shown(resolution_id)
  );

CREATE POLICY portal_resolutions_other_roles ON portal_resolutions
  FOR ALL TO PUBLIC
  USING (current_user <> 'gremion_public_reader')
  WITH CHECK (current_user <> 'gremion_public_reader');

GRANT SELECT (resolution_id, protocol_id, sequence_nr, number, text, result,
              standing, standing_by, revisits, revisit_kind)
  ON portal_resolutions TO gremion_public_reader;
