-- gremion:phase expand
-- gremion:manual-dump pg_dump -Fc of the customer's vault database before a hand upgrade (docs/runbooks/tenant-lifecycle.md)
-- modules/vault/migrations/003_vault_e2e_schema.sql
--
-- The end-to-end schema of the vault. The server holds ciphertext, wrapped keys and public keys
-- only: every key is derived or opened in the browser, so there is no column that holds a plaintext
-- or an unwrapped key, and nothing here can produce one. Binary values are bytea.
--
--   vault_unit            one row once a unit has a key; the key-tree parent is written ONCE at creation
--                         (the council has none) and is what reach is computed from
--   vault_unit_version    one row per key version: its commitment, the SHA-256 of its holder proof,
--                         and the continuity tag that links it to the version before
--   vault_member          the people who may hold a unit's key: active, or revoked
--   vault_member_wrap     the unit key wrapped to a person's public key, one per (unit, version, person)
--   vault_parent_wrap     a unit key wrapped under its parent's key
--   vault_user_key        a person's public key; vault_seed_wrap / vault_key_store their sealed seed and pins
--   vault_recovery(_wrap) the recovery public key and, per council version, the council key wrapped to it
--   vault_entry           an entry: an overview and a secret, each a ciphertext, a client-chosen id
--   vault_rotation        the one open key rotation of a unit
--   vault_log             who did what: append-only
--
-- Where kernel data meets this database there is NO foreign key: unit ids and user ids come from the
-- kernel and are stored as plain uuid and text. The leaf's own tables are not tied together by foreign
-- keys either: each write is one transaction of the leaf, a unit is never deleted, and a person's rows
-- are erased by one function, so a key between them would only add a second way for an erasure to
-- fail half way.
--
-- The old tables vault_item and access_log of 001 and 002 stay. No code reads them; no real data was
-- ever written to them. They are dropped by a later contract migration, after the first release that
-- contains this schema (the expand/contract lint refuses a DROP in an expand file).
--
-- THE LOG IS APPEND-ONLY, and not by privilege: the lifecycle grants the app role SELECT, INSERT,
-- UPDATE and DELETE on every table after each migration run, so a REVOKE would not outlive it. A
-- BEFORE UPDATE OR DELETE row trigger and a BEFORE TRUNCATE statement trigger on vault_log raise
-- vault_log_append_only unless current_user is the table owner (the role that runs the migrations).
-- The trigger function is deliberately NOT a SECURITY DEFINER function: it has to see the caller.
-- The only writer of existing rows is vault_erase_subject(text), a SECURITY DEFINER function owned
-- by that same role: inside it current_user is the owner, so the trigger lets exactly its statement
-- through. It replaces a person's id in actor and subject with erased-<first 16 hex of sha256(id)>
-- and touches no other column. Its search_path is pinned (pg_temp last), every object in it is
-- schema-qualified, EXECUTE is revoked from PUBLIC, and it is granted to the module's app role. The
-- role m_vault_app must exist when this file runs: the lifecycle creates both module roles before it
-- migrates, and a database migrated without it (a bare test database) has to create the role first.
-- The GRANT is deliberately unconditional: a missing role fails the whole file loudly and rolls it
-- back, never a silent skip that would leave the function callable by nobody. (A conditional grant
-- would need a DO block, which the expand-contract lint refuses and does not let a waiver cover.)
--
-- vault_log.detail never holds a user id (only unit ids, entry ids, versions, key ids and counts): a
-- person appears in actor and subject only, which is what erasure replaces.

SET LOCAL lock_timeout = '5s';

CREATE TABLE vault_unit (
  unit_id         UUID PRIMARY KEY,
  parent_unit_id  UUID,
  current_version INT,
  CONSTRAINT vault_unit_version_positive CHECK (current_version IS NULL OR current_version >= 1),
  CONSTRAINT vault_unit_not_own_parent CHECK (parent_unit_id IS NULL OR parent_unit_id <> unit_id)
);

CREATE INDEX vault_unit_parent_idx ON vault_unit (parent_unit_id);

CREATE TABLE vault_unit_version (
  unit_id        UUID NOT NULL,
  version        INT NOT NULL,
  commitment     BYTEA NOT NULL,
  proof_hash     BYTEA NOT NULL,
  continuity_tag BYTEA,
  created_by     TEXT NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (unit_id, version),
  CONSTRAINT vault_unit_version_positive CHECK (version >= 1)
);

CREATE TABLE vault_member (
  unit_id    UUID NOT NULL,
  user_id    TEXT NOT NULL,
  state      TEXT NOT NULL DEFAULT 'active',
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (unit_id, user_id),
  CONSTRAINT vault_member_state CHECK (state IN ('active', 'revoked'))
);

CREATE TABLE vault_member_wrap (
  unit_id    UUID NOT NULL,
  version    INT NOT NULL,
  user_id    TEXT NOT NULL,
  key_id     BYTEA NOT NULL,
  wrap       BYTEA NOT NULL,
  key_tag    BYTEA NOT NULL,
  granted_by TEXT NOT NULL,
  granted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (unit_id, version, user_id),
  CONSTRAINT vault_member_wrap_version_positive CHECK (version >= 1)
);

CREATE INDEX vault_member_wrap_user_idx ON vault_member_wrap (user_id, unit_id);

CREATE TABLE vault_parent_wrap (
  unit_id        UUID NOT NULL,
  version        INT NOT NULL,
  parent_version INT NOT NULL,
  wrap           BYTEA NOT NULL,
  PRIMARY KEY (unit_id, version, parent_version),
  CONSTRAINT vault_parent_wrap_versions_positive CHECK (version >= 1 AND parent_version >= 1)
);

CREATE TABLE vault_user_key (
  user_id    TEXT PRIMARY KEY,
  public_key BYTEA NOT NULL,
  key_id     BYTEA NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE vault_seed_wrap (
  user_id       TEXT NOT NULL,
  credential_id TEXT NOT NULL,
  wrap          BYTEA NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, credential_id)
);

CREATE TABLE vault_key_store (
  user_id    TEXT PRIMARY KEY,
  revision   INT NOT NULL DEFAULT 1,
  blob       BYTEA NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT vault_key_store_revision_positive CHECK (revision >= 1)
);

-- One active recovery key at a time; a replaced row keeps its dates and loses its wraps.
CREATE TABLE vault_recovery (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  public_key  BYTEA NOT NULL,
  state       TEXT NOT NULL DEFAULT 'active',
  created_by  TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  replaced_at TIMESTAMPTZ,
  CONSTRAINT vault_recovery_state CHECK (state IN ('active', 'replaced'))
);

CREATE UNIQUE INDEX vault_recovery_one_active ON vault_recovery ((true)) WHERE state = 'active';

-- One row per council key version since the recovery key was made.
CREATE TABLE vault_recovery_wrap (
  recovery_id  UUID NOT NULL,
  unit_version INT NOT NULL,
  wrap         BYTEA NOT NULL,
  pk_tag       BYTEA NOT NULL,
  PRIMARY KEY (recovery_id, unit_version),
  CONSTRAINT vault_recovery_wrap_version_positive CHECK (unit_version >= 1)
);

-- The id is chosen by the client (the ciphertext is bound to it); every other uuid key is generated here.
CREATE TABLE vault_entry (
  id         UUID PRIMARY KEY,
  unit_id    UUID NOT NULL,
  version    INT NOT NULL,
  revision   INT NOT NULL DEFAULT 1,
  overview   BYTEA NOT NULL,
  secret     BYTEA NOT NULL,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT vault_entry_numbers_positive CHECK (version >= 1 AND revision >= 1)
);

CREATE INDEX vault_entry_unit_idx ON vault_entry (unit_id, created_at, id);
CREATE INDEX vault_entry_unit_version_idx ON vault_entry (unit_id, version);

-- The one open rotation of a unit: the primary key is the unit id.
CREATE TABLE vault_rotation (
  unit_id      UUID PRIMARY KEY,
  from_version INT NOT NULL,
  to_version   INT NOT NULL,
  started_by   TEXT NOT NULL,
  started_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT vault_rotation_forward CHECK (from_version >= 1 AND to_version > from_version)
);

CREATE TABLE vault_log (
  id       BIGSERIAL PRIMARY KEY,
  at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  actor    TEXT NOT NULL,
  kind     TEXT NOT NULL,
  unit_id  UUID,
  subject  TEXT,
  entry_id UUID,
  detail   JSONB NOT NULL DEFAULT '{}'::jsonb,
  CONSTRAINT vault_log_kind CHECK (kind IN (
    'key_register', 'key_replace', 'setup', 'grant', 'revoke', 'rotate_begin', 'rotate_read', 'rotate_finish',
    'reveal', 'ancestor_open', 'recovery_use', 'recovery_replace', 'import', 'export'
  ))
);

CREATE INDEX vault_log_unit_idx ON vault_log (unit_id, id DESC);
CREATE INDEX vault_log_actor_idx ON vault_log (actor);
CREATE INDEX vault_log_subject_idx ON vault_log (subject) WHERE subject IS NOT NULL;
CREATE INDEX vault_log_open_idx ON vault_log (actor, unit_id, at) WHERE kind = 'ancestor_open';

CREATE FUNCTION public.vault_log_append_only() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $fn$
BEGIN
  IF pg_catalog.pg_get_userbyid((SELECT c.relowner FROM pg_catalog.pg_class c WHERE c.oid = TG_RELID)) IS DISTINCT FROM current_user THEN
    RAISE EXCEPTION 'vault_log_append_only' USING DETAIL = 'vault_log is append-only: ' || TG_OP || ' is refused';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END
$fn$;

CREATE TRIGGER vault_log_append_only BEFORE UPDATE OR DELETE ON public.vault_log
  FOR EACH ROW EXECUTE FUNCTION public.vault_log_append_only();

CREATE TRIGGER vault_log_no_truncate BEFORE TRUNCATE ON public.vault_log
  FOR EACH STATEMENT EXECUTE FUNCTION public.vault_log_append_only();

-- Person erasure: replaces p_subject in vault_log.actor and vault_log.subject with a pseudonym of the
-- form erased-<first 16 hex of sha256(p_subject)>, and nothing else in the log. Answers how many rows
-- it changed. An id that already is a pseudonym, and an empty one, are refused.
CREATE FUNCTION public.vault_erase_subject(p_subject text) RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
  pseudonym text;
  changed bigint;
BEGIN
  IF p_subject IS NULL OR p_subject = '' OR p_subject LIKE 'erased-%' THEN
    RAISE EXCEPTION 'erase_subject_invalid';
  END IF;
  pseudonym := 'erased-' || pg_catalog.substr(pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_subject, 'UTF8')), 'hex'), 1, 16);
  UPDATE public.vault_log
     SET actor = CASE WHEN actor = p_subject THEN pseudonym ELSE actor END,
         subject = CASE WHEN subject = p_subject THEN pseudonym ELSE subject END
   WHERE actor = p_subject OR subject = p_subject;
  GET DIAGNOSTICS changed = ROW_COUNT;
  RETURN changed;
END
$fn$;

REVOKE ALL ON FUNCTION public.vault_erase_subject(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.vault_erase_subject(text) TO m_vault_app;
