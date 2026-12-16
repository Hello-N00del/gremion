-- gremion:phase expand
-- kernel-api chain, bodies (usermgmt U1): the columns the roster move needs on the structure and people tables,
-- the "end now" instant on membership and tenure, the one liveness predicate and the append-only roster_change
-- ledger. Every statement is additive: nullable or literal-default columns, NOT VALID checks, new objects.
--  * org_unit.app_unit_id / seat.app_seat_id: the legacy ids (org_units.id, committee_roles.id) the port keeps returning.
--    Offices created after the cutover leave app_seat_id NULL.
--  * org_unit.member_role_key (amendment A14): what an ordinary member of a `group` unit may do is a setting of that
--    group. NULL = the member bundle; or member, helper, initiative_member, or a customer-defined role owned by the
--    group that is not privileged and carries no privileged capability. No default and no foreign key: the derive
--    trigger (authz 0008) validates the value when it reads it.
--  * seat.grace_days: how long after planned_end_on an office stays held (derived grants, 0008).
--  * membership.ended_at / tenure.ended_at: "end now" is stored as the true date AND this instant. Rights end at once;
--    a planned end (ended_at NULL), even one on today's date, stays live until the end of that day. The two cases are
--    distinguishable only by this column.
--  * idt.is_live(): the single definition of "live" for the PDP statute facts, quorum and the port. The derived-grant
--    triggers (0008) apply the same rule themselves, because they also need the scheduled case and the seat's grace
--    days. It reads the database clock; the database runs in one fixed time zone.
SET lock_timeout = '5s';

ALTER TABLE idt.org_unit ADD COLUMN app_unit_id uuid;
ALTER TABLE idt.org_unit ADD COLUMN member_role_key text;
CREATE UNIQUE INDEX org_unit_customer_id_app_unit_id_key ON idt.org_unit (customer_id, app_unit_id)
  WHERE app_unit_id IS NOT NULL;

ALTER TABLE idt.seat ADD COLUMN app_seat_id uuid;
CREATE UNIQUE INDEX seat_customer_id_app_seat_id_key ON idt.seat (customer_id, app_seat_id)
  WHERE app_seat_id IS NOT NULL;
ALTER TABLE idt.seat ADD COLUMN grace_days integer NOT NULL DEFAULT 14;
ALTER TABLE idt.seat ADD CONSTRAINT seat_grace_days_check CHECK (grace_days BETWEEN 0 AND 90) NOT VALID;

ALTER TABLE idt.membership ADD COLUMN ended_at timestamptz;
ALTER TABLE idt.tenure ADD COLUMN ended_at timestamptz;

CREATE FUNCTION idt.is_live(valid_from date, valid_until date, ended_at timestamptz) RETURNS boolean
  LANGUAGE sql STABLE AS $$
  SELECT valid_from <= current_date
     AND (valid_until IS NULL OR valid_until >= current_date)
     AND (ended_at IS NULL OR ended_at > now())
$$;
COMMENT ON FUNCTION idt.is_live(date, date, timestamptz) IS 'usermgmt U1: the one liveness predicate of membership (valid_from, valid_until, ended_at) and tenure (starts_on, ended_on, ended_at)';

-- DB-IDT-ROSTERCHANGE: what changed on the roster and on what basis (election, decision, paper). Append-only.
CREATE TABLE idt.roster_change (
  change_id            uuid          NOT NULL DEFAULT uuidv7(),
  customer_id          uuid          NOT NULL,
  body_id              uuid          NOT NULL,
  org_unit_id          uuid,
  kind                 text          NOT NULL,
  person_id            uuid,
  membership_id        uuid,
  tenure_id            uuid,
  before               jsonb,
  after                jsonb,
  basis_kind           text,
  basis_ref            uuid,
  basis_note           text,
  actor_kind           text          NOT NULL,
  actor_id             uuid,
  at                   timestamptz   NOT NULL DEFAULT now(),
  CONSTRAINT roster_change_pkey PRIMARY KEY (change_id),
  CONSTRAINT roster_change_change_id_check CHECK (uuid_extract_version(change_id) = 7),
  CONSTRAINT roster_change_kind_check CHECK (kind IN ('voting', 'office_assign', 'office_end', 'term_shift', 'note')),
  CONSTRAINT roster_change_basis_kind_check CHECK (basis_kind IN ('election', 'decision', 'paper')),
  CONSTRAINT roster_change_basis_note_check CHECK (char_length(basis_note) <= 500),
  CONSTRAINT roster_change_actor_check CHECK (actor_kind IN ('person', 'operator', 'system')
    AND (actor_kind = 'system') = (actor_id IS NULL))
);
CREATE INDEX roster_change_body_id_at_idx ON idt.roster_change (body_id, at);
CREATE INDEX roster_change_org_unit_id_at_idx ON idt.roster_change (org_unit_id, at) WHERE org_unit_id IS NOT NULL;
CREATE INDEX roster_change_person_id_idx ON idt.roster_change (person_id) WHERE person_id IS NOT NULL;
CREATE TRIGGER roster_change_no_update_trg BEFORE UPDATE ON idt.roster_change
  FOR EACH ROW EXECUTE FUNCTION idt.refuse_update();
CREATE TRIGGER roster_change_no_delete_trg BEFORE DELETE ON idt.roster_change
  FOR EACH ROW EXECUTE FUNCTION idt.refuse_delete();
CREATE TRIGGER roster_change_no_truncate_trg BEFORE TRUNCATE ON idt.roster_change
  FOR EACH STATEMENT EXECUTE FUNCTION idt.refuse_truncate();
ALTER TABLE idt.roster_change ENABLE ROW LEVEL SECURITY;
ALTER TABLE idt.roster_change FORCE ROW LEVEL SECURITY;
CREATE POLICY roster_change_tenant_pol ON idt.roster_change
  USING (customer_id = (SELECT idt.current_customer_id()))
  WITH CHECK (customer_id = (SELECT idt.current_customer_id()));
COMMENT ON TABLE idt.roster_change IS 'DB-IDT-ROSTERCHANGE | K3 | rp-idt-tenure | trigger: customer erased (database dropped); append-only';
