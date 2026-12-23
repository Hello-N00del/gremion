// The system writer of the kernel model (user management, U7): the ONE writer the jobs that have no signed-in
// person use (the cutover backfill, erasure, member import, seed, provisioning, the removal worker, person
// enable/disable). Everything a signed-in person does goes through the kernel API instead (U10a).
//
// WHAT IT IS: plain SQL on `idt.*` inside the caller's transaction, as the app role (the explicit grants of
// tenant-store `kernel-app-reader`: INSERT and UPDATE on nine tables, never DELETE). It carries no rule of its own.
// The rules are the database's: the derived-grant triggers (a membership writes its `membership_default` grant,
// a tenure its `seat_tenure` grant, both closed again in the same statement), the statute-bound, owner-scope,
// seat-bundle and last-admin guards. A refusal of the database surfaces UNCHANGED (SQLSTATE and message).
//
// EVERY WRITE sets created_by_kind / updated_by_kind = 'system', membership source `import`, grant source
// `migration`. EVERY REMOVAL ACT (endMembership / endTenure from a removal path, endAllForUser, erasePerson,
// setPersonState('disabled')) takes effect at once: it sets `ended_at = now()` (or revokes at once), plan Amendment 5.
//
// NEVER ON CONFLICT DO UPDATE on membership or tenure: the derive triggers fire on any UPDATE OF their columns,
// so a re-run would revoke and re-mint every derived grant. A row is looked up by its natural key and inserted
// only when absent; `created_at` is set at the insert (the row trigger refuses a changed created_at later).
//
// A person has to sit in a COMMITTEE to vote or hold an office: org_unit_id is nullable in idt.membership and
// idt.seat, but this writer refuses a membership, a seat or a tenure without a unit (`committee_required`): a row
// without one would make the derived grant body-wide, and the roster facts answer per committee.
import { randomBytes } from 'node:crypto'
import { VENDOR_ROLES } from '@gremion/rights'
import type { Sql } from '@gremion/db'
import { getDb } from '$lib/server/db'
import type { PgTransaction } from '$lib/server/db/tx'
import { requireTenant } from '$lib/server/tenant/context'
import {
  ADMINISTRATION_BODY_KIND,
  ADMINISTRATION_BODY_NAME,
  ERASED_PLACEHOLDER_PSEUDONYM,
  UNKNOWN_MEMBER,
  clampName,
  noEmailAddress,
  usableEmail,
  type ParticipationKind,
  type TenureEndReason,
} from './mapping'

/** The roster rows of the kernel model: SQL of the backfill, the writer and the verify run on this transaction. */
export type KernelTx = PgTransaction

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface KernelWriteOptions {
  /** Test seam: the pool to write through. Default: the current tenant's pool. */
  db?: Sql
  /** Test seam: the customer id to set. Default: the current tenant's id. */
  customerId?: string
}

/**
 * One READ-WRITE transaction whose first statement names the customer (every idt table is FORCE ROW LEVEL SECURITY on it, and the
 * derived-grant triggers refuse to run without it). kernelRead is read only; the writer needs this one.
 */
export async function kernelWrite<T>(fn: (tx: KernelTx) => Promise<T>, opts: KernelWriteOptions = {}): Promise<T> {
  const customerId = opts.customerId ?? requireTenant().id
  if (!UUID.test(customerId)) throw new RangeError(`kernelWrite: the customer id is not a uuid: ${JSON.stringify(customerId)}`)
  const db = opts.db ?? getDb()
  return (await db.begin(async (tx) => {
    await tx`SELECT set_config('gremion.customer_id', ${customerId}, true)`
    return fn(tx as unknown as KernelTx)
  })) as T
}

/** The kernel model is not ready for the roster: the catalogue sync has not written its rows, or the unit kinds are missing. */
export class RosterPreconditionError extends Error {
  override name = 'RosterPreconditionError'
  constructor(
    readonly code: 'catalogue_not_synced' | 'kinds_missing',
    readonly missing: readonly string[],
    message: string,
  ) {
    super(message)
  }
}

const BODY_KINDS = ['stura', 'referat', 'initiative', ADMINISTRATION_BODY_KIND] as const
const UNIT_KINDS = ['council', 'committee', 'group'] as const

/**
 * Before the first membership insert: the rows the derived grants point at must exist. A customer whose catalogue sync has not written its
 * role rows yet has none, and the first membership would fail with 23503 half way through a run. So the run is refused up front with a code, naming what is missing: `catalogue_not_synced` (a vendor role of the rights catalogue has
 * no active row) or `kinds_missing` (the unit kinds the migrate hook seeds).
 */
export async function assertCatalogueReady(tx: KernelTx): Promise<void> {
  const wantRoles = VENDOR_ROLES.map((r) => r.key)
  const have = (await tx`SELECT role_key FROM idt.role WHERE state = 'active' AND role_key = ANY(${wantRoles}::text[])`) as unknown as { role_key: string }[]
  const haveSet = new Set(have.map((r) => r.role_key))
  const missingRoles = wantRoles.filter((k) => !haveSet.has(k))
  if (missingRoles.length > 0) {
    throw new RosterPreconditionError('catalogue_not_synced', missingRoles, `the rights catalogue is not synced into this customer: no active idt.role row for ${missingRoles.join(', ')}`)
  }
  const wantKinds = [...BODY_KINDS.map((k) => `body:${k}`), ...UNIT_KINDS.map((k) => `unit:${k}`)]
  const kinds = (await tx`SELECT level || ':' || kind_key AS k FROM idt.org_unit_kind WHERE state = 'active'`) as unknown as { k: string }[]
  const haveKinds = new Set(kinds.map((r) => r.k))
  const missingKinds = wantKinds.filter((k) => !haveKinds.has(k))
  if (missingKinds.length > 0) throw new RosterPreconditionError('kinds_missing', missingKinds, `the unit kinds are not seeded into this customer: ${missingKinds.join(', ')}`)
}

export type AccountState = 'invited' | 'active' | 'disabled' | 'erased'

interface PersonResult {
  personId: string
  created: boolean
  /** the state of the person row as it is now (a row that was found is returned as it is) */
  state: AccountState
  /** the address was replaced by the no-address form (none given, unusable, or already used by another person) */
  emailFallback: boolean
}

interface MembershipInput {
  bodyId: string
  /** the committee: required */
  unitId: string | null
  personId: string
  kind: ParticipationKind | 'initiative_lead'
  voting: boolean
  /** YYYY-MM-DD */
  validFrom: string
  /** the legacy joined_at, as the database wrote it; set as created_at at the insert */
  createdAt?: string
  source?: 'import' | 'admin' | 'control_panel' | 'provisioning'
}

interface TenureInput {
  bodyId: string
  seatId: string
  personId: string
  startsOn: string
  plannedEndOn?: string | null
  endedOn?: string | null
  endReason?: TenureEndReason | null
  /** how `ended_at` is set: the instant a legacy row was archived (`archivedAt`), the moment of this write, or not at all */
  endedAt?: 'archive' | 'now' | null
  archivedAt?: string | null
  createdAt?: string
  electionRef?: string | null
  source?: 'election' | 'appointment'
  /**
   * The legacy rows this office has now, each as `<person id>|<start day>`. A tenure of the office that is not among them was written by an earlier run and
   * its legacy row is gone. Where such a row overlaps this tenure it makes room first: it ends the day before this one starts, and a row that started
   * on that day or later is withdrawn. Left out: no other row is touched.
   */
  legacyRows?: ReadonlySet<string>
  /**
   * The row has no holder (an erased person). An earlier run may have written the same start day for the person who has been erased in the legacy roster
   * since: that row is TAKEN OVER by this person, in one statement with its end. Needs `legacyRows`.
   */
  erased?: boolean
}

/**
 * A superseded record of an office (mapping.ts shiftSuccessions): it is written, or an earlier run's row is moved, into the parked window, where no
 * dated read shows it. `record` is the id of the legacy history row: a later run finds the parked tenure by it, and the record's own dates are kept
 * with it in the note.
 */
interface SupersededInput {
  record: string
  bodyId: string
  seatId: string
  personId: string
  startsOn: string
  plannedEndOn: string | null
  endedOn: string | null
  endReason: TenureEndReason | null
  archivedAt: string | null
  createdAt: string
  source: 'election' | 'appointment'
  /** the legacy rows that hold days, as TenureInput.legacyRows: a row one of them claims is never moved */
  legacyRows: ReadonlySet<string>
  /** the record has no holder (an erased person) */
  erased: boolean
}

interface SeatInput {
  appSeatId: string | null
  bodyId: string
  /** the committee: required */
  unitId: string | null
  title: string
  fillMode: 'direct_election' | 'appointment'
  graceDays: number
  /** the office bundle role (created empty when it does not exist yet); null = the office confers no rights */
  roleKey: string | null
  createdAt?: string
}

/**
 * `same_day_restart`: an earlier membership of the same kind in the committee ended NOW and started on or after the day this one would start (or ends later
 * than it): the inclusive validity ranges would overlap (the kernel's own startMembership refuses the same case); it clears on the next day.
 * `scheduled`: a membership of the same kind in the committee is booked for a later day: it overlaps the one that would start today.
 * Nothing is written for either.
 */
export type PlaceOutcome = 'added' | 'present' | 'person_disabled' | 'person_erased' | 'person_unknown' | 'same_day_restart' | 'scheduled'

interface ChangeInput {
  bodyId: string
  unitId?: string | null
  kind: 'voting' | 'office_assign' | 'office_end' | 'term_shift' | 'note'
  personId?: string | null
  membershipId?: string | null
  tenureId?: string | null
  before?: unknown
  after?: unknown
  basis?: { kind: 'election' | 'decision' | 'paper'; ref?: string | null; note?: string | null }
  /** a note code (an exact string, at most 500 characters) */
  note?: string | null
}

interface EndOptions {
  reason: 'term_end' | 'resigned' | 'removed' | 'data_correction' | 'succeeded'
  /** a planned end on this day (YYYY-MM-DD); without `now` */
  on?: string
  /** end at once: the true date today AND ended_at = now() (a removal act is always this) */
  now?: boolean
}

export interface SystemWriter {
  ensurePerson(sub: string, display: { name: string; email: string }): Promise<string>
  /** `enabled: false`: a new row starts disabled (the account exists but is switched off); a row that is found is never changed here */
  ensurePersonDetailed(sub: string, display: { name: string; email: string; enabled?: boolean }): Promise<PersonResult>
  /** a subject Keycloak no longer knows: a disabled person named by the code constant */
  ensureUnknownPerson(sub: string): Promise<PersonResult>
  /** the name and the address of a person follow the account; null = the account is gone (the code constant and the no-address form). Writes only a difference */
  describePerson(personId: string, sub: string, display: { name: string; email: string } | null): Promise<void>
  /** the one shared person of every erased holder in the history */
  ensureErasedPlaceholder(): Promise<string>
  ensureAdministrationBody(): Promise<string>
  ensureBody(i: { appRootId: string; kindKey: string; name: string; createdAt?: string }): Promise<string>
  /** `orgUnitId`: the id the unit takes (a committee made now has one id as `org_units.id`, `org_unit_id` and `app_unit_id`); default: the table's own */
  ensureOrgUnit(i: { appUnitId: string; orgUnitId?: string; bodyId: string; parentOrgUnitId: string | null; kindKey: string; name: string; createdAt?: string }): Promise<string>
  ensureOfficeRole(i: { roleKey: string; unitId: string; label: string; capabilityKeys?: readonly string[] }): Promise<void>
  upsertSeat(i: SeatInput): Promise<{ seatId: string; created: boolean }>
  startMembership(i: MembershipInput): Promise<{ membershipId: string; created: boolean }>
  /**
   * INSERT IF ABSENT (the semantics of addOrgUnitMemberIfAbsent): a person who already holds a LIVE membership in the committee is never touched
   * (`present`), a disabled or erased person is never placed (`person_disabled`, `person_erased`: no reactivation), a membership of the same kind that ended
   * today or starts later is not overlapped (`same_day_restart`, `scheduled`: nothing is written; a predecessor that ended today and started earlier moves to the
   * day before, as in the kernel), and a row that is written is written once. Unlike startMembership it never finds a row by a key and updates it. The source is `provisioning` by default (the backfill owns
   * `import`: it follows the legacy roster and would end such a row as an orphan).
   */
  placeMemberIfAbsent(i: MembershipInput): Promise<{ membershipId: string | null; outcome: PlaceOutcome }>
  /**
   * `closed`: an open tenure of an earlier run was ended by this call (the notes of an end belong to that moment, `created` is false then).
   * `movedEnd`: a tenure an earlier run had already CLOSED now ends on another day (a successor has since started on or before its end day, or was corrected).
   */
  startTenure(i: TenureInput): Promise<{ tenureId: string; created: boolean; closed: boolean; movedEnd: boolean }>
  /** Idempotent by `record`. `created`: this call parked it (inserted or moved). */
  parkSupersededTenure(i: SupersededInput): Promise<{ tenureId: string; created: boolean }>
  endMembership(membershipId: string, o: EndOptions): Promise<void>
  endTenure(tenureId: string, o: EndOptions): Promise<void>
  /** every open membership and tenure of the person ends at once (`now: true`) */
  endAllForUser(personId: string): Promise<void>
  /** ends everything at once, revokes every remaining grant, and blanks the person (display name, address, subject) */
  erasePerson(personId: string): Promise<void>
  /** `disabled`: the account is off and the grants that are not derived from the roster are revoked at once; derived ones stay with the roster (the account state floors them) */
  setPersonState(personId: string, state: 'active' | 'disabled'): Promise<void>
  /** a customer-scoped role held in the administration body, source `migration`; idempotent */
  grantCustomerRole(personId: string, roleKey: string, bodyId: string): Promise<{ grantId: string; created: boolean }>
  /** the live customer-scoped role grants of source `migration` in the administration body (what an earlier run wrote from the realm roles) */
  listMigrationAdminGrants(bodyId: string): Promise<{ grantId: string; personId: string; roleKey: string }[]>
  /**
   * The persons the backfill made (by their note) that still have a subject, and what speaks against blanking one whose subject is gone everywhere:
   * `holdsAdminGrant` a live customer-scoped grant, `foreignRows` a row of the person that is not from the backfill (or a place where one cannot be ruled out).
   */
  listBackfillPersons(): Promise<{ personId: string; sub: string; state: AccountState; holdsAdminGrant: boolean; foreignRows: boolean }[]>
  /** revokes one such grant at once; the last-council-admin guard of the database refuses the last one, unchanged */
  revokeMigrationGrant(grantId: string): Promise<void>
  /**
   * The backfilled memberships and tenures whose legacy row no longer exists (a member removed, an assignment deleted after an earlier run) end at
   * once (data_correction) and carry the orphan code, so the cutover check does not count them. `keep` holds the keys of the legacy rows that exist:
   * `<subject>|<legacy unit id>` for memberships, `<legacy office id>|<subject or empty>|<start day>` for tenures, and `superseded` the ids of the
   * history rows that are parked (a parked tenure whose record is no longer one of them gets the orphan code).
   */
  endOrphans(keep: { memberships: ReadonlySet<string>; tenures: ReadonlySet<string>; superseded: ReadonlySet<string> }): Promise<{ memberships: number; tenures: number }>
  recordChange(c: ChangeInput): Promise<string>
}

const hex = (n: number) => randomBytes(n).toString('hex')

async function bodyNameFree(tx: KernelTx, name: string): Promise<boolean> {
  const rows = (await tx`SELECT 1 FROM idt.body WHERE lower(name) = lower(${name}) AND state = 'active' LIMIT 1`) as unknown as unknown[]
  return rows.length === 0
}

/** A body name is unique among the active bodies: a taken one takes the first 8 characters of an id behind it. */
async function freeBodyName(tx: KernelTx, wanted: string, tag: string): Promise<string> {
  const name = clampName(wanted)
  if (await bodyNameFree(tx, name)) return name
  const tagged = `${name.slice(0, 188)} (${tag.replace(/-/g, '').slice(0, 8)})`
  if (await bodyNameFree(tx, tagged)) return tagged
  return `${name.slice(0, 170)} (${tag.replace(/-/g, '').slice(0, 8)}-${hex(3)})`
}

const MANDATE_COLUMN = 'mandate_beschluss_ref'

/** The warning code of a backfilled row whose legacy row is gone: ended at once, never counted by the cutover check. */
const ORPHAN_CODE = 'backfill_orphan'

/** The note that says the backfill made this person (no column of idt.person does): only such a person is ever blanked by a run. */
export const NOTE_BACKFILL_PERSON = 'backfill_person'

/** The note a withdrawn tenure gets (its dates are kept in `before`). */
const NOTE_ASSIGNMENT_WITHDRAWN = 'assignment_withdrawn'
/** The warning code of a parked, superseded record, and the note that names its legacy row and keeps its dates in `before`. */
const SUPERSEDED_CODE = 'backfill_superseded'
const NOTE_SUPERSEDED_PARKED = 'superseded_record_parked'
/** the note of the kernel's own succession rule: a predecessor that ended now moves to the day before its successor starts */
const NOTE_SUCCESSION_DAY_SHIFT = 'succession_day_shift'

/**
 * Where a row is parked that has to give up all of its days: the window, and its meaning, are the kernel API's (services/kernel-api/src/bodies/roster.ts
 * PARKED_FROM, PARKED_DAYS). A row can neither be deleted nor have an empty range, so it takes one free day far before any real date, and no dated read shows it.
 */
const PARKED_FROM = '1900-01-01'
const PARKED_DAYS = 3650

export function systemWriter(tx: KernelTx): SystemWriter {
  const requireUnit = (what: string, unitId: string | null): string => {
    if (unitId === null || unitId === undefined) throw new RosterWriteError('committee_required', `${what} needs a committee: a row without one would not belong to any committee`)
    return unitId
  }

  async function revokeGrants(personId: string, opts: { derivedToo: boolean }): Promise<void> {
    await tx`
      UPDATE idt.authz_grant
         SET state = 'revoked', revoked_at = now(), revoked_by_kind = 'system', revoked_by = NULL, revoke_reason = 'person_disabled', updated_by_kind = 'system', updated_by = NULL
       WHERE subject_person_id = ${personId} AND state IN ('scheduled', 'active')
         AND (${opts.derivedToo}::boolean OR source NOT IN ('membership_default', 'seat_tenure'))`
  }

  /** The address this person can carry: the one given, or the no-address form when there is none, it is unusable, or another person already has it. */
  async function freeAddress(sub: string, email: string | null, self: string | null): Promise<{ address: string; fallback: boolean }> {
    const taken = async (a: string) => ((await tx`SELECT 1 FROM idt.person WHERE email_lower = lower(${a}) AND person_id IS DISTINCT FROM ${self}::uuid LIMIT 1`) as unknown as unknown[]).length > 0
    const given = usableEmail(email)
    if (given !== null && !(await taken(given))) return { address: given, fallback: false }
    let address = noEmailAddress(sub)
    for (let n = 1; (await taken(address)) && n < 6; n++) address = noEmailAddress(sub).replace('@', `${n}@`)
    return { address, fallback: true }
  }

  /** The first day of the parked window the office has free. */
  async function parkedDay(seatId: string): Promise<string> {
    const rows = (await tx`
      SELECT d::text AS d FROM (SELECT ${PARKED_FROM}::date + g.n AS d FROM generate_series(0, ${PARKED_DAYS}::int) AS g(n)) AS free
       WHERE NOT EXISTS (SELECT 1 FROM idt.tenure o WHERE o.seat_id = ${seatId} AND daterange(o.starts_on, o.ended_on, '[]') @> free.d)
       ORDER BY d LIMIT 1`) as unknown as { d: string }[]
    return rows[0]!.d
  }

  /** A tenure without a legacy row leaves the days from `from` on to the row that has one (an open one ends today at the latest, as endOrphans ends it). */
  async function makeRoom(t: { tenure_id: string; person_id: string; starts_on: string; ended_on: string | null; seatId: string; bodyId: string; unitId: string | null }, from: string): Promise<void> {
    if (t.starts_on < from) {
      await tx`
        UPDATE idt.tenure SET ended_on = CASE WHEN ended_on IS NULL THEN least(${from}::date - 1, greatest(starts_on, current_date)) ELSE ${from}::date - 1 END, end_reason = coalesce(end_reason, 'data_correction'), ended_at = CASE WHEN ended_on IS NULL THEN now() ELSE ended_at END,
               warning_codes = CASE WHEN ${ORPHAN_CODE} = ANY(warning_codes) THEN warning_codes ELSE array_append(warning_codes, ${ORPHAN_CODE}) END, updated_by_kind = 'system', updated_by = NULL
         WHERE tenure_id = ${t.tenure_id}`
      return
    }
    await tx`
      UPDATE idt.tenure SET starts_on = free.d, ended_on = free.d, end_reason = 'data_correction', ended_at = coalesce(ended_at, now()),
             warning_codes = CASE WHEN ${ORPHAN_CODE} = ANY(warning_codes) THEN warning_codes ELSE array_append(warning_codes, ${ORPHAN_CODE}) END, updated_by_kind = 'system', updated_by = NULL
        FROM (SELECT ${PARKED_FROM}::date + g.n AS d FROM generate_series(0, ${PARKED_DAYS}::int) AS g(n)
               WHERE NOT EXISTS (SELECT 1 FROM idt.tenure o WHERE o.seat_id = ${t.seatId} AND daterange(o.starts_on, o.ended_on, '[]') @> (${PARKED_FROM}::date + g.n))
               ORDER BY g.n LIMIT 1) AS free
       WHERE tenure_id = ${t.tenure_id}`
    await w.recordChange({ bodyId: t.bodyId, unitId: t.unitId, kind: 'note', personId: t.person_id, tenureId: t.tenure_id, before: { startsOn: t.starts_on, endedOn: t.ended_on }, note: NOTE_ASSIGNMENT_WITHDRAWN })
  }

  async function foundPerson(sub: string): Promise<PersonResult | null> {
    const rows = (await tx`SELECT person_id, account_state FROM idt.person WHERE idp_subject = ${sub}`) as unknown as { person_id: string; account_state: AccountState }[]
    return rows[0] ? { personId: rows[0].person_id, created: false, state: rows[0].account_state, emailFallback: false } : null
  }

  const w: SystemWriter = {
    async ensurePersonDetailed(sub, display) {
      const found = await foundPerson(sub)
      if (found) return found
      const { address, fallback } = await freeAddress(sub, display.email, null)
      const enabled = display.enabled !== false
      const rows = (await tx`
        INSERT INTO idt.person (customer_id, idp_subject, display_name, email, pseudonym, account_state, activated_at, disabled_at, created_by_kind, updated_by_kind)
        VALUES (idt.current_customer_id(), ${sub}, ${display.name}, ${address}, ${'p_' + hex(12)}, ${enabled ? 'active' : 'disabled'}, ${enabled ? tx`now()` : null}, ${enabled ? null : tx`now()`}, 'system', 'system')
        RETURNING person_id`) as unknown as { person_id: string }[]
      return { personId: rows[0]!.person_id, created: true, state: enabled ? 'active' : 'disabled', emailFallback: fallback }
    },

    async describePerson(personId, sub, display) {
      const rows = (await tx`SELECT display_name, email FROM idt.person WHERE person_id = ${personId} AND account_state <> 'erased'`) as unknown as { display_name: string; email: string }[]
      if (!rows[0]) return
      const name = display === null ? UNKNOWN_MEMBER : display.name
      const { address } = await freeAddress(sub, display === null ? null : display.email, personId)
      if (rows[0].display_name === name && rows[0].email === address) return
      await tx`UPDATE idt.person SET display_name = ${name}, email = ${address}, updated_by_kind = 'system', updated_by = NULL WHERE person_id = ${personId}`
    },

    async ensurePerson(sub, display) {
      return (await w.ensurePersonDetailed(sub, display)).personId
    },

    async ensureUnknownPerson(sub) {
      const found = await foundPerson(sub)
      if (found) return found
      const { address } = await freeAddress(sub, null, null)
      const rows = (await tx`
        INSERT INTO idt.person (customer_id, idp_subject, display_name, email, pseudonym, account_state, disabled_at, created_by_kind, updated_by_kind)
        VALUES (idt.current_customer_id(), ${sub}, ${UNKNOWN_MEMBER}, ${address}, ${'p_' + hex(12)}, 'disabled', now(), 'system', 'system')
        RETURNING person_id`) as unknown as { person_id: string }[]
      return { personId: rows[0]!.person_id, created: true, state: 'disabled', emailFallback: true }
    },

    async ensureErasedPlaceholder() {
      const found = (await tx`SELECT person_id FROM idt.person WHERE pseudonym = ${ERASED_PLACEHOLDER_PSEUDONYM}`) as unknown as { person_id: string }[]
      if (found[0]) return found[0].person_id
      const rows = (await tx`
        INSERT INTO idt.person (customer_id, pseudonym, account_state, erased_at, erasure_trigger_kind, created_by_kind, updated_by_kind)
        VALUES (idt.current_customer_id(), ${ERASED_PLACEHOLDER_PSEUDONYM}, 'erased', now(), 'admin_erasure', 'system', 'system')
        RETURNING person_id`) as unknown as { person_id: string }[]
      return rows[0]!.person_id
    },

    async ensureAdministrationBody() {
      const found = (await tx`SELECT body_id FROM idt.body WHERE kind_key = ${ADMINISTRATION_BODY_KIND} AND state = 'active' ORDER BY created_at, body_id LIMIT 1`) as unknown as { body_id: string }[]
      if (found[0]) return found[0].body_id
      const name = await freeBodyName(tx, ADMINISTRATION_BODY_NAME, hex(4))
      const rows = (await tx`
        INSERT INTO idt.body (customer_id, kind_key, name, created_by_kind, updated_by_kind)
        VALUES (idt.current_customer_id(), ${ADMINISTRATION_BODY_KIND}, ${name}, 'system', 'system')
        RETURNING body_id`) as unknown as { body_id: string }[]
      return rows[0]!.body_id
    },

    async ensureBody(i) {
      const found = (await tx`SELECT body_id FROM idt.org_unit WHERE app_unit_id = ${i.appRootId}`) as unknown as { body_id: string }[]
      if (found[0]) return found[0].body_id
      const name = await freeBodyName(tx, i.name, i.appRootId)
      const rows = (await tx`
        INSERT INTO idt.body (customer_id, kind_key, name, created_at, created_by_kind, updated_by_kind)
        VALUES (idt.current_customer_id(), ${i.kindKey}, ${name}, coalesce(${i.createdAt ?? null}::timestamptz, now()), 'system', 'system')
        RETURNING body_id`) as unknown as { body_id: string }[]
      return rows[0]!.body_id
    },

    async ensureOrgUnit(i) {
      const found = (await tx`SELECT org_unit_id, name FROM idt.org_unit WHERE app_unit_id = ${i.appUnitId}`) as unknown as { org_unit_id: string; name: string }[]
      const name = clampName(i.name)
      if (found[0]) {
        if (found[0].name !== name) await tx`UPDATE idt.org_unit SET name = ${name}, updated_by_kind = 'system', updated_by = NULL WHERE org_unit_id = ${found[0].org_unit_id}`
        return found[0].org_unit_id
      }
      const rows = (await tx`
        INSERT INTO idt.org_unit (${i.orgUnitId === undefined ? tx`` : tx`org_unit_id, `}customer_id, body_id, parent_org_unit_id, kind_key, name, app_unit_id, created_at, created_by_kind, updated_by_kind)
        VALUES (${i.orgUnitId === undefined ? tx`` : tx`${i.orgUnitId}::uuid, `}idt.current_customer_id(), ${i.bodyId}, ${i.parentOrgUnitId}, ${i.kindKey}, ${name}, ${i.appUnitId}, coalesce(${i.createdAt ?? null}::timestamptz, now()), 'system', 'system')
        RETURNING org_unit_id`) as unknown as { org_unit_id: string }[]
      return rows[0]!.org_unit_id
    },

    async ensureOfficeRole(i) {
      await tx`
        INSERT INTO idt.role (role_key, customer_id, label_de, label_en, scope_level, privileged, capability_keys, origin, state, owner_org_unit_id, created_by_kind, updated_by_kind)
        VALUES (${i.roleKey}, idt.current_customer_id(), ${clampName(i.label, 100)}, ${clampName(i.label, 100)}, 'body', false, ${[...(i.capabilityKeys ?? [])]}::text[], 'customer_defined', 'active', ${i.unitId}, 'system', 'system')
        ON CONFLICT (role_key) DO NOTHING`
    },

    async upsertSeat(i) {
      const unitId = requireUnit('an office', i.unitId)
      if (i.appSeatId !== null) {
        const found = (await tx`SELECT seat_id, title, fill_mode, grace_days FROM idt.seat WHERE app_seat_id = ${i.appSeatId}`) as unknown as { seat_id: string; title: string; fill_mode: string; grace_days: number }[]
        if (found[0]) {
          // an earlier run's office follows a later change of the legacy one (name, how it is filled, grace days)
          const title = clampName(i.title)
          if (found[0].title !== title || found[0].fill_mode !== i.fillMode || found[0].grace_days !== i.graceDays) {
            await tx`UPDATE idt.seat SET title = ${title}, fill_mode = ${i.fillMode}, grace_days = ${i.graceDays}, updated_by_kind = 'system', updated_by = NULL WHERE seat_id = ${found[0].seat_id}`
          }
          return { seatId: found[0].seat_id, created: false }
        }
      }
      if (i.roleKey !== null) await w.ensureOfficeRole({ roleKey: i.roleKey, unitId, label: i.title })
      const rows = (await tx`
        INSERT INTO idt.seat (customer_id, body_id, org_unit_id, title, seat_kind, fill_mode, holder_cardinality, voting, app_seat_id, grace_days, conferred_role_key, created_at, created_by_kind, updated_by_kind)
        VALUES (idt.current_customer_id(), ${i.bodyId}, ${unitId}, ${clampName(i.title)}, 'office', ${i.fillMode}, 'single', false, ${i.appSeatId}, ${i.graceDays}, ${i.roleKey}, coalesce(${i.createdAt ?? null}::timestamptz, now()), 'system', 'system')
        RETURNING seat_id`) as unknown as { seat_id: string }[]
      return { seatId: rows[0]!.seat_id, created: true }
    },

    async startMembership(i) {
      const unitId = requireUnit('a membership', i.unitId)
      const source = i.source ?? 'import'
      // A legacy member is unique per (unit, person), so a backfilled membership is found by that pair, NOT by its start day: the start is capped to
      // the day of the run, and a run repeated on another day must find the same row. The other sources keep the day in the key.
      const found = (source === 'import'
        ? await tx`
            SELECT membership_id, participation_kind, voting, warning_codes FROM idt.membership
             WHERE person_id = ${i.personId} AND org_unit_id = ${unitId} AND source = 'import' ORDER BY created_at, membership_id LIMIT 1`
        : await tx`
            SELECT membership_id, participation_kind, voting, warning_codes FROM idt.membership
             WHERE person_id = ${i.personId} AND org_unit_id = ${unitId} AND participation_kind = ${i.kind} AND valid_from = ${i.validFrom}::date`) as unknown as { membership_id: string; participation_kind: string; voting: boolean; warning_codes: string[] }[]
      if (found[0]) {
        if (source === 'import') {
          const row = found[0]
          if (row.warning_codes.includes(ORPHAN_CODE)) {
            // the legacy row is back: the membership is open again (the trigger derives its grant again)
            await tx`
              UPDATE idt.membership SET valid_until = NULL, ended_at = NULL, end_reason = NULL, participation_kind = ${i.kind}, voting = ${i.voting},
                     warning_codes = array_remove(warning_codes, ${ORPHAN_CODE}), updated_by_kind = 'system', updated_by = NULL
               WHERE membership_id = ${row.membership_id}`
          } else if (row.participation_kind !== i.kind || row.voting !== i.voting) {
            // a later change of the legacy row (the voting flag, the kind); a changed kind re-derives the grant by the trigger
            await tx`UPDATE idt.membership SET participation_kind = ${i.kind}, voting = ${i.voting}, updated_by_kind = 'system', updated_by = NULL WHERE membership_id = ${row.membership_id}`
          }
        }
        return { membershipId: found[0].membership_id, created: false }
      }
      const rows = (await tx`
        INSERT INTO idt.membership (customer_id, body_id, org_unit_id, person_id, participation_kind, voting, valid_from, source, created_at, created_by_kind, updated_by_kind)
        VALUES (idt.current_customer_id(), ${i.bodyId}, ${unitId}, ${i.personId}, ${i.kind}, ${i.voting}, ${i.validFrom}::date, ${source}, coalesce(${i.createdAt ?? null}::timestamptz, now()), 'system', 'system')
        RETURNING membership_id`) as unknown as { membership_id: string }[]
      return { membershipId: rows[0]!.membership_id, created: true }
    },

    async placeMemberIfAbsent(i) {
      const unitId = requireUnit('a membership', i.unitId)
      const person = (await tx`SELECT account_state FROM idt.person WHERE person_id = ${i.personId}`) as unknown as { account_state: AccountState }[]
      if (!person[0]) return { membershipId: null, outcome: 'person_unknown' }
      if (person[0].account_state === 'erased') return { membershipId: null, outcome: 'person_erased' }
      if (person[0].account_state === 'disabled') return { membershipId: null, outcome: 'person_disabled' }
      const live = (await tx`
        SELECT membership_id FROM idt.membership
         WHERE person_id = ${i.personId} AND org_unit_id = ${unitId} AND idt.is_live(valid_from, valid_until, ended_at) LIMIT 1`) as unknown as { membership_id: string }[]
      if (live[0]) return { membershipId: live[0].membership_id, outcome: 'present' }
      // The exclusion constraint of the table has no ended_at exemption and its ranges are inclusive: a membership of the same kind that ENDED NOW
      // (the product's removal) or has not started yet is not live, but it overlaps the one that starts today. The same rule as the kernel's startMembership:
      // a predecessor that ended today and started earlier moves to the day before; one that started today (or a booked one) is reported and nothing is written.
      const overlapping = (await tx`
        SELECT membership_id::text AS membership_id, valid_from::text AS valid_from, valid_until::text AS valid_until, (ended_at IS NOT NULL AND ended_at <= now()) AS ended_now
          FROM idt.membership
         WHERE person_id = ${i.personId} AND body_id = ${i.bodyId} AND coalesce(org_unit_id, body_id) = ${unitId} AND participation_kind = ${i.kind}
           AND daterange(valid_from, valid_until, '[]') && daterange(${i.validFrom}::date, NULL, '[]')
         ORDER BY valid_from FOR UPDATE`) as unknown as { membership_id: string; valid_from: string; valid_until: string | null; ended_now: boolean }[]
      if (overlapping.some((o) => !o.ended_now)) return { membershipId: null, outcome: 'scheduled' }
      if (overlapping.some((o) => o.valid_from >= i.validFrom || o.valid_until !== i.validFrom)) return { membershipId: null, outcome: 'same_day_restart' }
      for (const o of overlapping) {
        await tx`UPDATE idt.membership SET valid_until = (${i.validFrom}::date - 1), updated_by_kind = 'system', updated_by = NULL WHERE membership_id = ${o.membership_id}`
        await w.recordChange({ bodyId: i.bodyId, unitId, kind: 'term_shift', personId: i.personId, membershipId: o.membership_id, note: NOTE_SUCCESSION_DAY_SHIFT })
      }
      const rows = (await tx`
        INSERT INTO idt.membership (customer_id, body_id, org_unit_id, person_id, participation_kind, voting, valid_from, source, created_at, created_by_kind, updated_by_kind)
        VALUES (idt.current_customer_id(), ${i.bodyId}, ${unitId}, ${i.personId}, ${i.kind}, ${i.voting}, ${i.validFrom}::date, ${i.source ?? 'provisioning'}, coalesce(${i.createdAt ?? null}::timestamptz, now()), 'system', 'system')
        RETURNING membership_id`) as unknown as { membership_id: string }[]
      return { membershipId: rows[0]!.membership_id, outcome: 'added' }
    },

    async startTenure(i) {
      const seat = (await tx`SELECT org_unit_id, holder_cardinality FROM idt.seat WHERE seat_id = ${i.seatId}`) as unknown as { org_unit_id: string | null; holder_cardinality: string }[]
      if (!seat[0]) throw new RosterWriteError('seat_unknown', `seat ${i.seatId} does not exist`)
      requireUnit('an office tenure', seat[0].org_unit_id)
      const endedAt = i.endedAt === 'archive' ? tx`least(${i.archivedAt ?? null}::timestamptz, now())` : i.endedAt === 'now' ? tx`now()` : tx`NULL::timestamptz`
      type Found = { tenure_id: string; starts_on: string; planned_end_on: string | null; ended_on: string | null; end_reason: string | null; open: boolean; warning_codes: string[] }
      const COLUMNS = tx`t.tenure_id::text AS tenure_id, t.starts_on::text AS starts_on, t.planned_end_on::text AS planned_end_on, t.ended_on::text AS ended_on, t.end_reason, t.ended_on IS NULL AS open, t.warning_codes`
      let row = ((await tx`
        SELECT ${COLUMNS} FROM idt.tenure t WHERE t.seat_id = ${i.seatId} AND t.person_id = ${i.personId} AND t.starts_on = ${i.startsOn}::date`) as unknown as Found[])[0]
      let takenOver = false
      if (i.legacyRows) {
        // every other row of the office that overlaps this one and has no legacy row any more
        const stale = ((await tx`
          SELECT ${COLUMNS}, t.person_id::text AS person_id FROM idt.tenure t
           WHERE t.seat_id = ${i.seatId} AND t.tenure_id IS DISTINCT FROM ${row?.tenure_id ?? null}::uuid
           ORDER BY t.starts_on`) as unknown as (Found & { person_id: string })[]).filter(
          (t) => !i.legacyRows!.has(`${t.person_id}|${t.starts_on}`) && (t.ended_on === null || t.ended_on >= i.startsOn) && ((i.endedOn ?? null) === null || t.starts_on <= i.endedOn!),
        )
        for (const t of stale) {
          if (!row && i.erased && t.starts_on === i.startsOn) {
            row = t // the holder was erased since: the row goes to the placeholder below
            takenOver = true
          } else await makeRoom({ ...t, seatId: i.seatId, bodyId: i.bodyId, unitId: seat[0].org_unit_id }, i.startsOn)
        }
      }
      if (row) {
        const closes = (i.endedOn ?? null) !== null
        const orphaned = row.warning_codes.includes(ORPHAN_CODE)
        // open, or ended by endOrphans only because its legacy row was missing for a while
        const running = row.open || (orphaned && row.end_reason === 'data_correction')
        let closed = false
        let movedEnd = false
        if (!closes && !row.open) {
          // the legacy assignment is back (or runs again)
          await tx`
            UPDATE idt.tenure SET ended_on = NULL, end_reason = NULL, ended_at = NULL, planned_end_on = ${i.plannedEndOn ?? null}::date,
                   warning_codes = array_remove(warning_codes, ${ORPHAN_CODE}), updated_by_kind = 'system', updated_by = NULL
             WHERE tenure_id = ${row.tenure_id}`
        } else if (running && closes) {
          // an earlier run's open tenure was ended (or archived) in the legacy roster since: it ends the same way here
          await tx`
            UPDATE idt.tenure SET person_id = ${i.personId}, planned_end_on = ${i.plannedEndOn ?? null}::date, ended_on = ${i.endedOn ?? null}::date, end_reason = ${i.endReason ?? null}, ended_at = ${endedAt},
                   warning_codes = array_remove(warning_codes, ${ORPHAN_CODE}), updated_by_kind = 'system', updated_by = NULL
             WHERE tenure_id = ${row.tenure_id}`
          closed = true
        } else if (closes) {
          // A row an earlier run CLOSED. The end of an archived row is a fact of the legacy roster (the day it was archived, or the day before its successor), so it
          // is followed both ways. Any other end follows the day of the run: it only moves to an EARLIER day (a successor started on it since: the inclusive
          // seat range would refuse it) and must not drift forward. The holder moves in the same statement: an erased holder's row goes to the shared
          // placeholder whatever else changes.
          movedEnd = i.endedAt === 'archive' ? i.endedOn! !== row.ended_on! : i.endedOn! < row.ended_on!
          if (movedEnd || orphaned || takenOver) {
            await tx`
              UPDATE idt.tenure SET person_id = ${i.personId}, ended_on = ${movedEnd ? i.endedOn! : row.ended_on}::date, warning_codes = array_remove(warning_codes, ${ORPHAN_CODE}), updated_by_kind = 'system', updated_by = NULL
               WHERE tenure_id = ${row.tenure_id}`
          }
        } else if ((row.planned_end_on ?? null) !== (i.plannedEndOn ?? null)) {
          await tx`UPDATE idt.tenure SET planned_end_on = ${i.plannedEndOn ?? null}::date, updated_by_kind = 'system', updated_by = NULL WHERE tenure_id = ${row.tenure_id}`
        }
        return { tenureId: row.tenure_id, created: false, closed, movedEnd }
      }
      const rows = (await tx`
        INSERT INTO idt.tenure (customer_id, body_id, seat_id, seat_holder_cardinality, person_id, starts_on, planned_end_on, ended_on, end_reason, ended_at, source, ${tx(MANDATE_COLUMN)}, created_at, created_by_kind, updated_by_kind)
        VALUES (idt.current_customer_id(), ${i.bodyId}, ${i.seatId}, ${seat[0].holder_cardinality}, ${i.personId}, ${i.startsOn}::date, ${i.plannedEndOn ?? null}::date, ${i.endedOn ?? null}::date, ${i.endReason ?? null},
                ${endedAt}, ${i.source ?? 'appointment'}, ${i.electionRef ?? null}::uuid, coalesce(${i.createdAt ?? null}::timestamptz, now()), 'system', 'system')
        RETURNING tenure_id`) as unknown as { tenure_id: string }[]
      return { tenureId: rows[0]!.tenure_id, created: true, closed: false, movedEnd: false }
    },

    async endMembership(membershipId, o) {
      if (o.now) {
        await tx`UPDATE idt.membership SET valid_until = greatest(valid_from, current_date), end_reason = ${o.reason}, ended_at = now(), updated_by_kind = 'system', updated_by = NULL WHERE membership_id = ${membershipId}`
        return
      }
      if (!o.on) throw new RangeError('endMembership: a planned end needs `on` (YYYY-MM-DD)')
      await tx`UPDATE idt.membership SET valid_until = ${o.on}::date, end_reason = ${o.reason}, updated_by_kind = 'system', updated_by = NULL WHERE membership_id = ${membershipId}`
    },

    async endTenure(tenureId, o) {
      if (o.now) {
        await tx`UPDATE idt.tenure SET ended_on = greatest(starts_on, current_date), end_reason = ${o.reason}, ended_at = now(), updated_by_kind = 'system', updated_by = NULL WHERE tenure_id = ${tenureId}`
        return
      }
      if (!o.on) throw new RangeError('endTenure: a planned end needs `on` (YYYY-MM-DD)')
      await tx`UPDATE idt.tenure SET ended_on = ${o.on}::date, end_reason = ${o.reason}, updated_by_kind = 'system', updated_by = NULL WHERE tenure_id = ${tenureId}`
    },

    async endAllForUser(personId) {
      const memberships = (await tx`
        SELECT membership_id FROM idt.membership
         WHERE person_id = ${personId} AND (valid_until IS NULL OR valid_until >= current_date) AND (ended_at IS NULL OR ended_at > now())`) as unknown as { membership_id: string }[]
      for (const m of memberships) await w.endMembership(m.membership_id, { reason: 'removed', now: true })
      const tenures = (await tx`
        SELECT tenure_id FROM idt.tenure
         WHERE person_id = ${personId} AND (ended_on IS NULL OR ended_on >= current_date) AND (ended_at IS NULL OR ended_at > now())`) as unknown as { tenure_id: string }[]
      for (const t of tenures) await w.endTenure(t.tenure_id, { reason: 'removed', now: true })
    },

    async erasePerson(personId) {
      await w.endAllForUser(personId)
      await revokeGrants(personId, { derivedToo: true })
      await tx`
        UPDATE idt.person
           SET account_state = 'erased', display_name = NULL, email = NULL, idp_subject = NULL, erased_at = now(), erasure_trigger_kind = 'admin_erasure', updated_by_kind = 'system', updated_by = NULL
         WHERE person_id = ${personId}`
    },

    async setPersonState(personId, state) {
      if (state === 'disabled') {
        // the person guard of the database refuses the last council admin here, unchanged
        await tx`UPDATE idt.person SET account_state = 'disabled', disabled_at = now(), updated_by_kind = 'system', updated_by = NULL WHERE person_id = ${personId} AND account_state NOT IN ('erased')`
        await revokeGrants(personId, { derivedToo: false })
        return
      }
      const rows = (await tx`
        UPDATE idt.person SET account_state = 'active', activated_at = coalesce(activated_at, now()), updated_by_kind = 'system', updated_by = NULL
         WHERE person_id = ${personId} AND account_state IN ('invited', 'active', 'disabled') AND idp_subject IS NOT NULL
         RETURNING person_id`) as unknown as unknown[]
      if (rows.length === 0) throw new RosterWriteError('person_not_enableable', `person ${personId} cannot be enabled (erased, unknown or without an account)`)
    },

    async grantCustomerRole(personId, roleKey, bodyId) {
      const found = (await tx`
        SELECT grant_id FROM idt.authz_grant
         WHERE subject_person_id = ${personId} AND body_id = ${bodyId} AND grant_kind = 'role' AND role_key = ${roleKey} AND resource_id IS NULL
           AND source = 'migration' AND state IN ('scheduled', 'active')`) as unknown as { grant_id: string }[]
      if (found[0]) return { grantId: found[0].grant_id, created: false }
      const rows = (await tx`
        INSERT INTO idt.authz_grant (grant_id, customer_id, body_id, subject_person_id, grant_kind, role_key, valid_from, granter_kind, source, state, created_by_kind, updated_by_kind)
        VALUES (uuidv7(), idt.current_customer_id(), ${bodyId}, ${personId}, 'role', ${roleKey}, now(), 'system', 'migration', 'active', 'system', 'system')
        RETURNING grant_id`) as unknown as { grant_id: string }[]
      return { grantId: rows[0]!.grant_id, created: true }
    },

    async listMigrationAdminGrants(bodyId) {
      const rows = (await tx`
        SELECT grant_id::text AS grant_id, subject_person_id::text AS person_id, role_key FROM idt.authz_grant
         WHERE body_id = ${bodyId} AND grant_kind = 'role' AND resource_id IS NULL AND source = 'migration' AND state IN ('scheduled', 'active')
         ORDER BY grant_id`) as unknown as { grant_id: string; person_id: string; role_key: string }[]
      return rows.map((r) => ({ grantId: r.grant_id, personId: r.person_id, roleKey: r.role_key }))
    },

    async listBackfillPersons() {
      // the preferences belong to the kernel API: where this role may not read them, a row there cannot be ruled out
      const [{ readable }] = (await tx`SELECT has_table_privilege('idt.preference', 'SELECT') AS readable`) as unknown as [{ readable: boolean }]
      const preference = readable ? tx`EXISTS (SELECT 1 FROM idt.preference x WHERE x.person_id = p.person_id)` : tx`true`
      const rows = (await tx`
        SELECT p.person_id::text AS person_id, p.idp_subject, p.account_state,
               EXISTS (SELECT 1 FROM idt.authz_grant g WHERE g.subject_person_id = p.person_id AND g.resource_id IS NULL AND g.state IN ('scheduled', 'active')
                          AND g.source NOT IN ('membership_default', 'seat_tenure')) AS holds_admin_grant,
               (p.created_by_kind <> 'system' OR p.updated_by_kind <> 'system'
                 OR EXISTS (SELECT 1 FROM idt.membership m LEFT JOIN idt.org_unit u ON u.org_unit_id = m.org_unit_id
                             WHERE m.person_id = p.person_id AND (m.source <> 'import' OR m.created_by_kind <> 'system' OR u.app_unit_id IS NULL))
                 OR EXISTS (SELECT 1 FROM idt.tenure t JOIN idt.seat s ON s.seat_id = t.seat_id
                             WHERE t.person_id = p.person_id AND (t.created_by_kind <> 'system' OR s.app_seat_id IS NULL))
                 OR EXISTS (SELECT 1 FROM idt.authz_grant g
                             WHERE (g.subject_person_id = p.person_id AND (g.source NOT IN ('migration', 'membership_default', 'seat_tenure') OR g.created_by_kind <> 'system'))
                                OR g.granted_by = p.person_id OR g.revoked_by = p.person_id)
                 OR EXISTS (SELECT 1 FROM idt.roster_change c WHERE (c.person_id = p.person_id AND c.actor_kind <> 'system') OR c.actor_id = p.person_id)
                 OR ${preference}) AS foreign_rows
          FROM idt.person p
         WHERE p.idp_subject IS NOT NULL AND EXISTS (SELECT 1 FROM idt.roster_change n WHERE n.person_id = p.person_id AND n.kind = 'note' AND n.actor_kind = 'system' AND n.basis_note = ${NOTE_BACKFILL_PERSON})
         ORDER BY p.person_id`) as unknown as { person_id: string; idp_subject: string; account_state: AccountState; holds_admin_grant: boolean; foreign_rows: boolean }[]
      return rows.map((r) => ({ personId: r.person_id, sub: r.idp_subject, state: r.account_state, holdsAdminGrant: r.holds_admin_grant, foreignRows: r.foreign_rows }))
    },

    async revokeMigrationGrant(grantId) {
      await tx`
        UPDATE idt.authz_grant
           SET state = 'revoked', revoked_at = now(), revoked_by_kind = 'system', revoked_by = NULL, revoke_reason = 'manual', updated_by_kind = 'system', updated_by = NULL
         WHERE grant_id = ${grantId} AND state IN ('scheduled', 'active') AND source = 'migration'`
    },

    async parkSupersededTenure(i) {
      const seat = (await tx`SELECT org_unit_id, holder_cardinality FROM idt.seat WHERE seat_id = ${i.seatId}`) as unknown as { org_unit_id: string | null; holder_cardinality: string }[]
      if (!seat[0]) throw new RosterWriteError('seat_unknown', `seat ${i.seatId} does not exist`)
      const unitId = requireUnit('an office tenure', seat[0].org_unit_id)
      // parked by an earlier run: only the holder can still change (erased since), and a row left as an orphan is counted again
      const parked = (await tx`
        SELECT t.tenure_id::text AS tenure_id, t.person_id::text AS person_id, t.warning_codes FROM idt.tenure t
          JOIN idt.roster_change c ON c.tenure_id = t.tenure_id AND c.basis_note = ${NOTE_SUPERSEDED_PARKED}
         WHERE t.seat_id = ${i.seatId} AND c.before->>'record' = ${i.record} AND ${SUPERSEDED_CODE} = ANY(t.warning_codes)
         LIMIT 1`) as unknown as { tenure_id: string; person_id: string; warning_codes: string[] }[]
      if (parked[0]) {
        if (parked[0].person_id !== i.personId || parked[0].warning_codes.includes(ORPHAN_CODE)) {
          await tx`UPDATE idt.tenure SET person_id = ${i.personId}, warning_codes = array_remove(warning_codes, ${ORPHAN_CODE}), updated_by_kind = 'system', updated_by = NULL WHERE tenure_id = ${parked[0].tenure_id}`
        }
        return { tenureId: parked[0].tenure_id, created: false }
      }
      // the row an earlier run wrote for this record at its own dates: the same start day, claimed by no row that holds days
      const written = ((await tx`
        SELECT t.tenure_id::text AS tenure_id, t.person_id::text AS person_id FROM idt.tenure t
         WHERE t.seat_id = ${i.seatId} AND t.starts_on = ${i.startsOn}::date
         ORDER BY t.tenure_id`) as unknown as { tenure_id: string; person_id: string }[])
        .find((t) => !i.legacyRows.has(`${t.person_id}|${i.startsOn}`) && (i.erased || t.person_id === i.personId))
      const day = await parkedDay(i.seatId)
      const reason = i.endReason ?? 'data_correction'
      const endedAt = tx`least(coalesce(${i.archivedAt}::timestamptz, now()), now())`
      const inserted = written
        ? null
        : ((await tx`
            INSERT INTO idt.tenure (customer_id, body_id, seat_id, seat_holder_cardinality, person_id, starts_on, ended_on, end_reason, ended_at, source, warning_codes, created_at, created_by_kind, updated_by_kind)
            VALUES (idt.current_customer_id(), ${i.bodyId}, ${i.seatId}, ${seat[0].holder_cardinality}, ${i.personId}, ${day}::date, ${day}::date, ${reason}, ${endedAt}, ${i.source},
                    ARRAY[${SUPERSEDED_CODE}], ${i.createdAt}::timestamptz, 'system', 'system')
            RETURNING tenure_id::text AS tenure_id`) as unknown as { tenure_id: string }[])[0]!.tenure_id
      if (written) {
        await tx`
          UPDATE idt.tenure SET person_id = ${i.personId}, starts_on = ${day}::date, planned_end_on = NULL, ended_on = ${day}::date, end_reason = ${reason}, ended_at = coalesce(ended_at, ${endedAt}),
                 warning_codes = array_append(array_remove(array_remove(warning_codes, ${ORPHAN_CODE}), ${SUPERSEDED_CODE}), ${SUPERSEDED_CODE}), updated_by_kind = 'system', updated_by = NULL
           WHERE tenure_id = ${written.tenure_id}`
      }
      const tenureId = written?.tenure_id ?? inserted!
      await w.recordChange({
        bodyId: i.bodyId,
        unitId,
        kind: 'note',
        personId: i.personId,
        tenureId,
        before: { record: i.record, startsOn: i.startsOn, endedOn: i.endedOn, plannedEndOn: i.plannedEndOn },
        note: NOTE_SUPERSEDED_PARKED,
      })
      return { tenureId, created: true }
    },

    async endOrphans(keep) {
      const ms = (await tx`
        SELECT m.membership_id, p.idp_subject, u.app_unit_id::text AS app_unit_id
          FROM idt.membership m JOIN idt.person p ON p.person_id = m.person_id JOIN idt.org_unit u ON u.org_unit_id = m.org_unit_id
         WHERE m.source = 'import' AND u.app_unit_id IS NOT NULL AND NOT (${ORPHAN_CODE} = ANY(m.warning_codes))`) as unknown as { membership_id: string; idp_subject: string | null; app_unit_id: string }[]
      let memberships = 0
      for (const m of ms) {
        if (keep.memberships.has(`${m.idp_subject ?? ''}|${m.app_unit_id}`)) continue
        await tx`
          UPDATE idt.membership SET valid_until = greatest(valid_from, current_date), end_reason = 'data_correction', ended_at = now(),
                 warning_codes = array_append(warning_codes, ${ORPHAN_CODE}), updated_by_kind = 'system', updated_by = NULL
           WHERE membership_id = ${m.membership_id}`
        memberships++
      }
      const ts = (await tx`
        SELECT t.tenure_id, p.idp_subject, s.app_seat_id::text AS app_seat_id, t.starts_on::text AS starts_on, t.ended_on IS NULL AS open,
               ${SUPERSEDED_CODE} = ANY(t.warning_codes) AS parked,
               (SELECT c.before->>'record' FROM idt.roster_change c WHERE c.tenure_id = t.tenure_id AND c.basis_note = ${NOTE_SUPERSEDED_PARKED} ORDER BY c.change_id DESC LIMIT 1) AS record
          FROM idt.tenure t JOIN idt.person p ON p.person_id = t.person_id JOIN idt.seat s ON s.seat_id = t.seat_id
         WHERE s.app_seat_id IS NOT NULL AND NOT (${ORPHAN_CODE} = ANY(t.warning_codes))`) as unknown as { tenure_id: string; idp_subject: string | null; app_seat_id: string; starts_on: string; open: boolean; parked: boolean; record: string | null }[]
      let tenures = 0
      for (const t of ts) {
        // a parked row holds none of its record's dates: its record decides
        if (t.parked ? keep.superseded.has(t.record ?? '') : keep.tenures.has(`${t.app_seat_id}|${t.idp_subject ?? ''}|${t.starts_on}`)) continue
        if (t.open) {
          await tx`
            UPDATE idt.tenure SET ended_on = greatest(starts_on, current_date), end_reason = 'data_correction', ended_at = now(),
                   warning_codes = array_append(warning_codes, ${ORPHAN_CODE}), updated_by_kind = 'system', updated_by = NULL
             WHERE tenure_id = ${t.tenure_id}`
        } else {
          await tx`UPDATE idt.tenure SET warning_codes = array_append(warning_codes, ${ORPHAN_CODE}), updated_by_kind = 'system', updated_by = NULL WHERE tenure_id = ${t.tenure_id}`
        }
        tenures++
      }
      return { memberships, tenures }
    },

    async recordChange(c) {
      const rows = (await tx`
        INSERT INTO idt.roster_change (customer_id, body_id, org_unit_id, kind, person_id, membership_id, tenure_id, before, after, basis_kind, basis_ref, basis_note, actor_kind)
        VALUES (idt.current_customer_id(), ${c.bodyId}, ${c.unitId ?? null}, ${c.kind}, ${c.personId ?? null}, ${c.membershipId ?? null}, ${c.tenureId ?? null},
                ${c.before === undefined ? null : tx.json(c.before as never)}, ${c.after === undefined ? null : tx.json(c.after as never)},
                ${c.basis?.kind ?? null}, ${c.basis?.ref ?? null}::uuid, ${c.note ?? c.basis?.note ?? null}, 'system')
        RETURNING change_id`) as unknown as { change_id: string }[]
      return rows[0]!.change_id
    },

  }
  return w
}

/** A refusal of the writer itself (not of the database). The database's own errors are never wrapped. */
export class RosterWriteError extends Error {
  override name = 'RosterWriteError'
  constructor(
    readonly code: 'committee_required' | 'seat_unknown' | 'person_not_enableable',
    message: string,
  ) {
    super(message)
  }
}
