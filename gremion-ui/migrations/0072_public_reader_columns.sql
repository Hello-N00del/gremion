-- gremion:phase expand
-- 0072_public_reader_columns.sql
-- Public portal: of org_units and protocols, the portal's database role
-- (gremion_public_reader) reads the columns the portal uses.
--
--   org_units   id, name, description, parent_id, visibility, created_at
--   protocols   id, committee_id, meeting_date, title, body_html,
--               pdf_nextcloud_path, status, created_at
--
-- These are the columns the portal's queries
-- (gremion-public/src/lib/server/public-db.ts) select, filter and sort by; the
-- policies of 0071 read only columns among them. A query that names another column
-- is refused with "permission denied". So a change to what the portal reads changes
-- the query and, through a new migration, this grant. A column added to either
-- table later is not granted by this file.
--
-- The REVOKE takes back the role's SELECT on the whole of both tables, the GRANTs
-- give it back by column. The runner applies the file in one transaction, so a
-- portal that is serving meanwhile reads either before or after it. No other role's
-- rights change. Running the file again leaves the same rights. Running
-- 0058_public_reader_grants.sql again by hand grants the whole tables once more:
-- run this file again after it.
--
-- The role exists wherever this file runs: 0058_public_reader_grants.sql aborts
-- without it.
--
-- Tenant-local (db-per-tenant). No file-level BEGIN/COMMIT: the runner wraps each file.
-- Inverse:
--   GRANT SELECT ON org_units, protocols TO gremion_public_reader;
SET LOCAL lock_timeout = '5s';

REVOKE SELECT ON org_units, protocols FROM gremion_public_reader;

GRANT SELECT (id, name, description, parent_id, visibility, created_at)
  ON org_units TO gremion_public_reader;

GRANT SELECT (id, committee_id, meeting_date, title, body_html, pdf_nextcloud_path, status, created_at)
  ON protocols TO gremion_public_reader;
