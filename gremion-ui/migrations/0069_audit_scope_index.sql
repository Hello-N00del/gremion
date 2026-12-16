-- gremion:phase expand
-- 0069_audit_scope_index.sql
-- User management, wave 1: the audit reader of the members pages asks "the entries of these
-- scopes" (a committee id, or the customer's administration body id). By convention
-- audit_log.new_value starts with `<scope uuid>:` (36 characters), so an expression index on
-- left(new_value, 36) serves `left(new_value, 36) = ANY($1)` with a keyset on created_at.
-- Exception to the convention: some entries write JSON in new_value, so this index does not serve
-- them, and a reader must resolve their scope another way. `mandate.revoked` carries the committee id
-- as `orgUnitId` inside the JSON: match it there. The entries `resolution_challenge.raised`,
-- `resolution_challenge.decided` and `protocol_resolution.decided` carry a `resolutionId` and no
-- committee id: resolve it through protocol_resolutions.protocol_id -> protocols.committee_id.
-- `protocol.submission_withdrawn` carries a `protocolId` and no committee id: resolve it through
-- protocols.committee_id.
--
-- Additive: a new index changes no row and no column. An older copy of the app does not know it.
-- Tenant-local (db-per-tenant). No file-level BEGIN/COMMIT: the runner wraps each file.
-- Inverse (this statement; the integration test migration-inverse.integration.test.ts reads it from here and runs it):
--   DROP INDEX audit_log_scope_idx;
SET LOCAL lock_timeout = '5s';

CREATE INDEX audit_log_scope_idx ON audit_log ((left(new_value, 36)));
