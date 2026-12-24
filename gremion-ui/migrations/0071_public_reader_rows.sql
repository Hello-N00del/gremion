-- gremion:phase expand
-- 0071_public_reader_rows.sql
-- Public portal: of org_units and protocols, the portal's database role
-- (gremion_public_reader) sees the rows the portal shows.
--
--   org_units   visibility = 'all_members'
--   protocols   status = 'published', of a unit with visibility = 'all_members'
--
-- These are the conditions of the portal's own queries
-- (gremion-public/src/lib/server/public-db.ts), so the queries answer as before. A
-- row outside them is not returned to the role: no row, not an error. A change to
-- what the portal shows changes the query and, through a new migration, the policy.
--
-- TWO POLICIES PER TABLE. With row security on, a role that neither owns a table nor
-- has BYPASSRLS sees no row unless a policy names it. <table>_other_roles names every
-- role but the portal's and lets all rows through, so the portal role is the only one
-- narrowed, and who may read or write at all stays with the table grants. The app role
-- owns these tables or is a member of their owner, so row security does not bind it
-- either way; the second policy is for a role that is neither. Both policies compare
-- current_user by NAME: a role made a member of gremion_public_reader counts as any
-- other role. No file in this repository makes one.
--
-- Not FORCE: the owner keeps every row. A full copy of the database is taken by the
-- owner, a member of it, a superuser or a BYPASSRLS role; any other role has to ask
-- for row security explicitly.
--
-- The role exists wherever this file runs: 0058_public_reader_grants.sql aborts
-- without it.
--
-- Tenant-local (db-per-tenant). No file-level BEGIN/COMMIT: the runner wraps each file.
-- Inverse:
--   DROP POLICY protocols_public_portal ON protocols;
--   DROP POLICY protocols_other_roles ON protocols;
--   ALTER TABLE protocols DISABLE ROW LEVEL SECURITY;
--   DROP POLICY org_units_public_portal ON org_units;
--   DROP POLICY org_units_other_roles ON org_units;
--   ALTER TABLE org_units DISABLE ROW LEVEL SECURITY;
SET LOCAL lock_timeout = '5s';

ALTER TABLE org_units ENABLE ROW LEVEL SECURITY;

CREATE POLICY org_units_public_portal ON org_units
  FOR SELECT TO gremion_public_reader
  USING (visibility = 'all_members');

CREATE POLICY org_units_other_roles ON org_units
  FOR ALL TO PUBLIC
  USING (current_user <> 'gremion_public_reader')
  WITH CHECK (current_user <> 'gremion_public_reader');

ALTER TABLE protocols ENABLE ROW LEVEL SECURITY;

CREATE POLICY protocols_public_portal ON protocols
  FOR SELECT TO gremion_public_reader
  USING (
    status = 'published'
    AND EXISTS (
      SELECT 1 FROM org_units u
      WHERE u.id = protocols.committee_id AND u.visibility = 'all_members'
    )
  );

CREATE POLICY protocols_other_roles ON protocols
  FOR ALL TO PUBLIC
  USING (current_user <> 'gremion_public_reader')
  WITH CHECK (current_user <> 'gremion_public_reader');
