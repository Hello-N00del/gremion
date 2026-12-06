-- gremion:phase expand
-- modules/handover/migrations/001_init.sql
--
-- Handover leaf schema: tracks (one per office) with a living playbook, the handover event
-- PREPARING -> READY -> HANDOFF -> SIGNED with its signatories, gaps, module steps, questions and
-- stored module contributions, and the sealed snapshot with its per-field values and redactions.
--
-- Where kernel data meets this database there is NO foreign key: user ids, role ids and org unit
-- ids come from the kernel and are stored as plain uuid or text. Referential integrity of those is
-- the app half's job (it resolves them before the leaf is called). The leaf's own tables reference
-- each other normally.
--
-- Sealing: handover_snapshot, handover_snapshot_value and handover_snapshot_redaction are made
-- immutable by migration 002. Their foreign keys are RESTRICT, never CASCADE, so deleting a track or
-- an event cannot take a sealed record with it.
--
-- Idempotent (IF NOT EXISTS) so a re-run against an already migrated database is a no-op.
-- Inverse (development only; the sealed tables refuse deletes): DROP the tables in reverse order.

CREATE TABLE IF NOT EXISTS handover_track (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  key                  TEXT NOT NULL UNIQUE,
  name                 TEXT NOT NULL,
  description          TEXT,
  countersign_required BOOLEAN NOT NULL DEFAULT false,
  proposal_window_days INT NOT NULL DEFAULT 60,
  created_by           TEXT,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  archived_at          TIMESTAMPTZ,
  CONSTRAINT handover_track_proposal_window_days_range CHECK (proposal_window_days BETWEEN 1 AND 365)
);

-- Which office a track is for: a kernel role or a kernel org unit. resolved_org_unit_id is the unit
-- the binding resolved to when it was saved (a role binding names the unit its role sits in).
CREATE TABLE IF NOT EXISTS handover_track_binding (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  track_id              UUID NOT NULL REFERENCES handover_track(id) ON DELETE CASCADE,
  bind_kind             TEXT NOT NULL CHECK (bind_kind IN ('role', 'org_unit')),
  role_id               UUID,
  org_unit_id           UUID,
  resolved_org_unit_id  UUID,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT handover_track_binding_kind_xor CHECK (
    (bind_kind = 'role' AND role_id IS NOT NULL AND org_unit_id IS NULL) OR
    (bind_kind = 'org_unit' AND org_unit_id IS NOT NULL AND role_id IS NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_handover_track_binding
  ON handover_track_binding (track_id, bind_kind, COALESCE(role_id, org_unit_id));

-- The module contributions a track uses (a module id the catalogue knows; opaque text here).
CREATE TABLE IF NOT EXISTS handover_track_module (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  track_id    UUID NOT NULL REFERENCES handover_track(id) ON DELETE CASCADE,
  module_id   TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT handover_track_module_unique UNIQUE (track_id, module_id)
);

-- The playbook. A module section carries the module id of its provider; guided and free sections
-- never do. required sections feed the completeness gate.
CREATE TABLE IF NOT EXISTS handover_section (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  track_id      UUID NOT NULL REFERENCES handover_track(id) ON DELETE CASCADE,
  section_type  TEXT NOT NULL,
  source_kind   TEXT NOT NULL CHECK (source_kind IN ('module', 'guided', 'free')),
  module_id     TEXT,
  title         TEXT NOT NULL,
  body          TEXT,
  required      BOOLEAN NOT NULL DEFAULT false,
  sort_order    INT NOT NULL DEFAULT 0,
  updated_by    TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT handover_section_module_id_present CHECK ((source_kind = 'module') = (module_id IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS idx_handover_section_track ON handover_section (track_id, sort_order);

-- The handover itself. The state machine is enforced by the app and the leaf's store; the CHECK admits
-- only the four states. One OPEN event per person and track: a SIGNED one is history.
CREATE TABLE IF NOT EXISTS handover_event (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  track_id          UUID NOT NULL REFERENCES handover_track(id) ON DELETE CASCADE,
  state             TEXT NOT NULL DEFAULT 'PREPARING' CHECK (state IN ('PREPARING', 'READY', 'HANDOFF', 'SIGNED')),
  outgoing_user_id  TEXT NOT NULL,
  incoming_user_id  TEXT,
  term_end          DATE,
  frozen_at         TIMESTAMPTZ,
  signed_at         TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_handover_event_open
  ON handover_event (track_id, outgoing_user_id) WHERE state <> 'SIGNED';
CREATE INDEX IF NOT EXISTS idx_handover_event_track ON handover_event (track_id);

-- Designated signatories. A signature is signed_at plus the capacity signed in and the step-up time.
CREATE TABLE IF NOT EXISTS handover_event_signatory (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id      UUID NOT NULL REFERENCES handover_event(id) ON DELETE CASCADE,
  party_kind    TEXT NOT NULL CHECK (party_kind IN ('outgoing', 'incoming', 'witness', 'countersign')),
  user_id       TEXT NOT NULL,
  display_name  TEXT NOT NULL,
  capacity      TEXT,
  step_up_at    TIMESTAMPTZ,
  signed_at     TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_handover_signatory_event ON handover_event_signatory (event_id);

-- Documented gaps: the escape hatch for a required section or step left open on purpose, and the
-- event-level 'no successor' gap. section_id is NULL for an event-level gap or a step gap.
CREATE TABLE IF NOT EXISTS handover_event_gap (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id    UUID NOT NULL REFERENCES handover_event(id) ON DELETE CASCADE,
  section_id  UUID REFERENCES handover_section(id) ON DELETE SET NULL,
  step_key    TEXT,
  code        TEXT NOT NULL,
  note        TEXT,
  created_by  TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_handover_gap_event ON handover_event_gap (event_id);

-- The module steps of one event (materialised from the track's selected modules).
CREATE TABLE IF NOT EXISTS handover_event_step (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id      UUID NOT NULL REFERENCES handover_event(id) ON DELETE CASCADE,
  module_id     TEXT NOT NULL,
  step_id       TEXT NOT NULL,
  required      BOOLEAN NOT NULL DEFAULT false,
  completed_at  TIMESTAMPTZ,
  completed_by  TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT handover_event_step_unique UNIQUE (event_id, module_id, step_id)
);

CREATE INDEX IF NOT EXISTS idx_handover_event_step_event ON handover_event_step (event_id);

-- Questions of the successor and the answers of the outgoing person.
CREATE TABLE IF NOT EXISTS handover_event_question (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id     UUID NOT NULL REFERENCES handover_event(id) ON DELETE CASCADE,
  asked_by     TEXT NOT NULL,
  question     TEXT NOT NULL,
  answered_by  TEXT,
  answer       TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  answered_at  TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_handover_question_event ON handover_event_question (event_id);

-- What a module's provider answered for one event and section type. status says whether it answered
-- (ok), the module is off (inactive) or the provider failed (unavailable).
CREATE TABLE IF NOT EXISTS handover_event_contribution (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id      UUID NOT NULL REFERENCES handover_event(id) ON DELETE CASCADE,
  module_id     TEXT NOT NULL,
  section_type  TEXT NOT NULL,
  status        TEXT NOT NULL CHECK (status IN ('ok', 'inactive', 'unavailable')),
  payload       JSONB,
  fetched_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT handover_event_contribution_unique UNIQUE (event_id, module_id, section_type)
);

CREATE INDEX IF NOT EXISTS idx_handover_contribution_event ON handover_event_contribution (event_id);

-- The sealed snapshot. payload holds the document structure with a per-field commitment only; the
-- field values live in handover_snapshot_value so that erasure can remove a value and leave the
-- commitment. audit_log_id and audit_row_hash anchor the snapshot in the kernel's audit chain and are
-- set once, by handover_finalize_snapshot (migration 002); finalized_at says they are.
CREATE TABLE IF NOT EXISTS handover_snapshot (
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

CREATE TABLE IF NOT EXISTS handover_snapshot_value (
  snapshot_id  UUID NOT NULL REFERENCES handover_snapshot(id) ON DELETE RESTRICT,
  path         TEXT NOT NULL,
  value        TEXT,
  salt         TEXT,
  PRIMARY KEY (snapshot_id, path)
);

CREATE TABLE IF NOT EXISTS handover_snapshot_redaction (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  snapshot_id  UUID NOT NULL REFERENCES handover_snapshot(id) ON DELETE RESTRICT,
  path         TEXT NOT NULL,
  reason       TEXT NOT NULL,
  actor        TEXT NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_handover_redaction_snapshot ON handover_snapshot_redaction (snapshot_id);
