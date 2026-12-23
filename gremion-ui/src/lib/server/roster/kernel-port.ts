// The roster port, write side (user management, U10a): the legacy write functions of governance/org-units-db.ts and governance/governance-db.ts
// keep their names, parameters and return types; this module is what they do once `roster.source` says `kernel`. Each `port*` function owns
// BOTH branches of one write (the `app` branch is the legacy SQL its caller hands in) behind the fence of write-fence.ts.
//
// WHAT A KERNEL WRITE IS HERE: the same operation as the signed-in person, through the kernel API (kernel-writes.ts), on legacy ids in and
// legacy shapes out. Units are `org_units.id` (idt.org_unit.app_unit_id), offices `committee_roles.id` or the seat id, people the Keycloak subject.
// A person that idt does not know yet is made by the kernel's `ensurePerson` from their Keycloak account; one that it knows is never ensured again
// (the kernel's own self-placement fence would refuse a person ensuring themselves into a committee), and a disabled one is never turned active here.
//
// AFTER the kernel answered (outside the fence's transaction; a failure of any of it never makes the write look failed):
//   * the realm roles of a placed or unplaced person follow the roster (roster/realm-projection.ts). `sessions_not_ended` is tried once more with
//     `endSessions: true`; what still fails is REPORTED (reportRosterWarning), LOGGED by code and AUDITED by that code, and the next call retries;
//   * the kernel writes no audit entries, so this module writes the ones the act owes: `member.place` result `self` for a placement of oneself as
//     non-voting helper, and `mandate.revoked` as today.
//
// TERM DATES of a placement are carried: `termStart` is the membership's `validFrom` (today when none is given), `termEnd` its `validUntil`. A live
// membership whose stored dates differ from the dates the caller gives is corrected (`correctMembership`, together with the vote when that changes too).
// A `null` date never changes a stored one: the kernel has no "no start", and an omitted end is "no end given", not "remove the end" (the legacy upsert
// wrote the null; a caller that means to open a closed term has no route here yet). A placement that starts in the future is found by the lookup as well:
// a repeat corrects it and does not place the person twice, and a removal withdraws it.
//
// NOT CARRIED INTO THE KERNEL (named differences): the legacy row ids (a membership id or a tenure id takes their place), `poll` as an election method
// (folded into direct_election).
import { getKeycloakAdminClientForCurrentTenant } from '$lib/server/keycloak-admin'
import { writeAuditEntry, type AuditEntry } from '$lib/server/audit-db'
import type { PgTransaction } from '$lib/server/db/tx'
import type { AddOrgUnitMemberData, OrgUnitMember } from '../governance/org-units-db'
import type { ArchiveReason, CommitteeRole, RoleAssignment } from '../governance/governance-db'
import { rosterRead, unitIdFor } from './ids'
import { nameCustomerOn } from './tx-read'
import { errorToken } from './error-token'
import { KernelWriteError, type KernelWrites, type RosterBasis } from './kernel-writes'
import { displayNameOf, fillModeOf, graceDaysOf, isUuid, noEmailAddress, participationKindOf, usableEmail } from './mapping'
import { projectRealmRoles, ProjectionError, type ProjectionDeps } from './realm-projection'
import { RECALLED_BASIS_NOTE } from './read'
import { actorSubject, reportRosterWarning, rosterWrite, RosterPortError } from './write-fence'
import { electionMethodOf, isElectedOf, legacyMembershipType } from './view'

// ---- seams (the real ones by default; tests replace them) ---------------------------------------------------------------------

export interface KcAccount {
  firstName?: string | null
  lastName?: string | null
  username?: string | null
  email?: string | null
  enabled: boolean
}

export interface PortDeps {
  /** the Keycloak account of a subject, or null when the directory does not know it */
  kcAccount(subject: string): Promise<KcAccount | null>
  project(personId: string, deps: ProjectionDeps): Promise<unknown>
  /** passed to every projection (a test hands in its Keycloak stand-in here) */
  projection: ProjectionDeps
  audit(entry: AuditEntry): Promise<void>
}

const defaultDeps = (): PortDeps => ({
  async kcAccount(subject) {
    try {
      const u = await getKeycloakAdminClientForCurrentTenant().getUser(subject)
      return { firstName: u.firstName, lastName: u.lastName, username: u.username, email: u.email, enabled: u.enabled !== false }
    } catch (err) {
      if (err instanceof Error && err.message === 'User not found') return null
      throw err
    }
  },
  project: (personId, deps) => projectRealmRoles(personId, deps),
  projection: {},
  audit: (entry) => writeAuditEntry(entry),
})

export const portDeps: PortDeps = defaultDeps()

/** Test-only: the real seams again. */
export function resetPortDepsForTest(): void {
  Object.assign(portDeps, defaultDeps())
}

// ---- helpers -------------------------------------------------------------------------------------------------------------

type After = Array<() => Promise<void>>

/** Runs the follow-ups of a write that was done. A failure is logged by code and never rethrown. */
async function runAfter(steps: After): Promise<void> {
  for (const step of steps) {
    try {
      await step()
    } catch {
      console.error('[roster] a follow-up of a roster write failed (code after_write_failed); the write stands')
    }
  }
}

/** An audit entry the act owes after the kernel answered. A failure to write it is logged by code: the kernel's own roster ledger holds the act. */
function auditAfter(entry: Omit<AuditEntry, 'userId'> & { userId: string | null }): () => Promise<void> {
  return async () => {
    if (entry.userId === null) {
      console.error(`[roster] no actor for the audit entry ${entry.field} (code audit_no_actor)`)
      return
    }
    try {
      await portDeps.audit({ ...entry, userId: entry.userId })
    } catch {
      console.error(`[roster] the audit entry ${entry.field} could not be written (code audit_failed); the write stands`)
    }
  }
}

/**
 * The realm roles of a person after a placement or an unplacement. A failure is a WARNING, never an exception: the roster write was done, and
 * answering "failed" would make the user repeat it. The code is reported, logged and audited; the next call retries (the projection is idempotent).
 */
function projectAfter(personId: string, unitId: string): () => Promise<void> {
  return async () => {
    const run = (endSessions: boolean) => portDeps.project(personId, { ...portDeps.projection, ...(endSessions ? { endSessions: true } : {}) })
    let failure: string | null = null
    try {
      await run(false)
    } catch (err) {
      // only the projection's own errors speak of the directory; anything else (a read of the model, of the flag) is named as what it is
      const code = err instanceof ProjectionError ? err.code : 'projection_error'
      const cause = err instanceof ProjectionError ? err.cause : err
      console.error(`[roster] the realm roles could not follow a roster write (code ${code}, ${errorToken(cause)})`)
      if (code === 'sessions_not_ended') {
        // the role is gone, only the last logout failed: ask once more for the logout alone. If that fails too the code stays exactly this one
        try {
          await run(true)
        } catch {
          failure = 'sessions_not_ended'
        }
      } else {
        failure = code
      }
    }
    if (failure === null) return
    reportRosterWarning({ code: 'projection_failed', detail: failure, personId })
    await auditAfter({ userId: actorSubject(), field: 'roster.projection.failed', oldValue: null, newValue: `${unitId}:${personId}:${failure}` })()
  }
}

const ymd = (d: Date): string => d.toISOString().slice(0, 10)

/** A term date of the legacy shape as the day the kernel takes (yyyy-mm-dd), or null for none. A value that is no day is passed on as it is: the kernel refuses it. */
function dayOf(v: string | Date | null | undefined): string | null {
  if (v === null || v === undefined || v === '') return null
  return v instanceof Date ? ymd(v) : String(v).slice(0, 10)
}

// ---- lookups (reads of the kernel model, before the lock) ---------------------------------------------------------------------

interface LivePlacement {
  membershipId: string
  kind: string
  voting: boolean
  /** yyyy-mm-dd */
  validFrom: string
  /** yyyy-mm-dd, or null for an open end */
  validUntil: string | null
  createdAt: Date
}

interface PlacementLookup {
  today: string
  unit: { bodyId: string; orgUnitId: string }
  person: { personId: string; accountState: string } | null
  /** the account, read only when the person is not in idt yet and the write needs one */
  account: KcAccount | null
  live: LivePlacement[]
}

/** `on`: the caller's own transaction, when it has one: everything is read on it, so no second pool connection is asked for. */
async function lookupPlacement(appUnitId: string, subject: string, opts: { needAccount: boolean }, on?: PgTransaction): Promise<PlacementLookup> {
  if (on) await nameCustomerOn(on)
  const found = await rosterRead(on ? { tx: on } : {}, async (tx) => {
    const today = ((await tx`SELECT current_date::text AS d`) as unknown as { d: string }[])[0]!.d
    const unit = await unitIdFor(appUnitId, { tx })
    if (unit === null) return { today, unit: null, person: null, live: [] as LivePlacement[] }
    const people = (await tx`SELECT person_id, account_state FROM idt.person WHERE idp_subject = ${subject}`) as unknown as { person_id: string; account_state: string }[]
    const person = people[0] ? { personId: people[0].person_id, accountState: people[0].account_state } : null
    const live = person
      ? ((await tx`
          SELECT m.membership_id, m.participation_kind AS kind, m.voting, m.valid_from::text AS valid_from, m.valid_until::text AS valid_until, m.created_at FROM idt.membership m
           WHERE m.person_id = ${person.personId} AND m.org_unit_id = ${unit.orgUnitId}
             AND (idt.is_live(m.valid_from, m.valid_until, m.ended_at)
                  OR (m.ended_at IS NULL AND m.valid_from > current_date AND (m.valid_until IS NULL OR m.valid_until >= m.valid_from)))
           ORDER BY idt.is_live(m.valid_from, m.valid_until, m.ended_at) DESC, m.voting DESC, m.valid_from, m.membership_id`) as unknown as { membership_id: string; kind: string; voting: boolean; valid_from: string; valid_until: string | null; created_at: Date }[]).map((r) => ({ membershipId: r.membership_id, kind: r.kind, voting: r.voting, validFrom: r.valid_from, validUntil: r.valid_until, createdAt: r.created_at }))
      : []
    return { today, unit, person, live }
  })
  if (found.unit === null) throw new RosterPortError('unit_not_in_kernel')
  const account = found.person === null && opts.needAccount ? await portDeps.kcAccount(subject) : null
  return { today: found.today, unit: found.unit, person: found.person, account, live: found.live }
}

/** The person to write for: the one idt has, else the kernel's `ensurePerson` from their Keycloak account (never a disabled account). */
async function ensuredPerson(kw: KernelWrites, look: PlacementLookup, subject: string): Promise<string> {
  if (look.person !== null) return look.person.personId
  if (look.account === null) throw new RosterPortError('person_unknown')
  // a switched-off account is not made an active person by the way
  if (!look.account.enabled) throw new RosterPortError('account_disabled')
  const e = await kw.ensurePerson({
    idpSubject: subject,
    displayName: displayNameOf(look.account),
    email: usableEmail(look.account.email) ?? noEmailAddress(subject),
    orgUnitId: look.unit.orgUnitId,
  })
  return e.personId
}

async function readMember(membershipId: string, on?: PgTransaction): Promise<OrgUnitMember | null> {
  if (on) await nameCustomerOn(on)
  return rosterRead(on ? { tx: on } : {}, async (tx) => {
    const rows = (await tx`
      SELECT m.membership_id AS id, u.app_unit_id AS org_unit_id, p.idp_subject AS user_keycloak_id, m.participation_kind, m.valid_from AS term_start,
             m.valid_until AS term_end, m.voting, m.created_at AS joined_at
        FROM idt.membership m
        JOIN idt.org_unit u ON u.org_unit_id = m.org_unit_id
        JOIN idt.person p ON p.person_id = m.person_id
       WHERE m.membership_id = ${membershipId}`) as unknown as (Omit<OrgUnitMember, 'membership_type'> & { participation_kind: string })[]
    const r = rows[0]
    if (!r) return null
    const { participation_kind, ...rest } = r
    return { ...rest, membership_type: legacyMembershipType(participation_kind) }
  })
}

// ---- members ----------------------------------------------------------------------------------------------------------------

interface PlacementResult {
  membershipId: string | null
  inserted: boolean
  personId: string | null
  /** what the membership holds after this write, as far as the write itself knows it: answered when the row cannot be read back */
  held: Pick<OrgUnitMember, 'membership_type' | 'voting' | 'term_start' | 'term_end' | 'joined_at'>
}

const dateOf = (day: string | null): Date | null => (day === null ? null : new Date(day))

async function placeInKernel(kw: KernelWrites, look: PlacementLookup, data: AddOrgUnitMemberData, mode: 'upsert' | 'if_absent', after: After): Promise<PlacementResult> {
  if (data.requireExplicit) {
    // the vote is given or withheld on purpose; a term that ended before today would be accepted by the kernel and make a membership that is never live
    if (data.voting === undefined) throw new RosterPortError('voting_required')
    const until = dayOf(data.termEnd)
    if (until !== null && until < look.today) throw new RosterPortError('term_end_past')
  }
  const existing = look.live[0]
  if (existing) {
    const stored = { membership_type: legacyMembershipType(existing.kind), voting: existing.voting, term_start: dateOf(existing.validFrom), term_end: dateOf(existing.validUntil), joined_at: existing.createdAt }
    if (mode === 'if_absent') return { membershipId: existing.membershipId, inserted: false, personId: look.person?.personId ?? null, held: stored }
    // the legacy upsert overwrote the membership type; the kernel has no route that changes a kind but the vote: say so, never ignore it
    if (legacyMembershipType(existing.kind) !== data.membershipType) throw new RosterPortError('membership_type_change_unsupported')
    // an omitted flag keeps the stored one, as the legacy upsert did; a given term date that differs from the stored one is corrected in the same call
    const voteChanges = data.voting !== undefined && data.voting !== existing.voting
    const from = dayOf(data.termStart)
    const until = dayOf(data.termEnd)
    const dates = { ...(from !== null && from !== existing.validFrom ? { validFrom: from } : {}), ...(until !== null && until !== existing.validUntil ? { validUntil: until } : {}) }
    // no end given for a term that has one: the stored end stays (the legacy upsert wrote the null). Said, never silent.
    if (until === null && existing.validUntil !== null && look.person) reportRosterWarning({ code: 'term_end_kept', detail: 'membership', personId: look.person.personId })
    if (voteChanges || Object.keys(dates).length > 0) {
      await kw.correctMembership(existing.membershipId, { ...(voteChanges ? { voting: data.voting! } : {}), ...dates, ...(voteChanges && data.basis ? { basis: data.basis } : {}) })
    }
    // a repeated call is how a projection that failed after an earlier write is retried
    if (look.person) after.push(projectAfter(look.person.personId, data.orgUnitId))
    const held = { ...stored, voting: data.voting ?? existing.voting, term_start: dateOf(from ?? existing.validFrom), term_end: dateOf(until ?? existing.validUntil) }
    return { membershipId: existing.membershipId, inserted: false, personId: look.person?.personId ?? null, held }
  }
  const personId = await ensuredPerson(kw, look, data.userKeycloakId)
  const voting = data.voting ?? true
  const { kind } = participationKindOf(data.membershipType, voting)
  const w = await kw.startMembership(look.unit.bodyId, {
    personId,
    orgUnitId: look.unit.orgUnitId,
    participationKind: kind,
    voting,
    validFrom: dayOf(data.termStart) ?? look.today,
    ...(dayOf(data.termEnd) !== null ? { validUntil: dayOf(data.termEnd) } : {}),
    ...(data.basis ? { basis: data.basis } : {}),
  })
  // the one placement of oneself the kernel allows is audited here, as the kernel writes no audit entries
  const actor = actorSubject()
  if (actor !== null && actor === data.userKeycloakId && kind === 'non_voting_helper' && !voting) {
    after.push(auditAfter({ userId: actor, field: 'member.place', oldValue: null, newValue: `${data.orgUnitId}:${personId}:self` }))
  }
  after.push(projectAfter(personId, data.orgUnitId))
  const held = { membership_type: data.membershipType, voting, term_start: dateOf(dayOf(data.termStart) ?? look.today), term_end: dateOf(dayOf(data.termEnd)), joined_at: new Date() }
  return { membershipId: w.id, inserted: true, personId, held }
}

/**
 * The follow-ups of a placement or a removal. With a caller's own transaction they are started and not awaited: they read through the pool, and the
 * caller still holds a connection of it.
 */
function followUp(after: After, callerTx: PgTransaction | undefined): Promise<void> {
  const done = runAfter(after)
  return callerTx ? Promise.resolve() : done
}

/** addOrgUnitMember: an upsert. `app` is the legacy SQL. */
export async function portAddMember(tx: PgTransaction | undefined, data: AddOrgUnitMemberData, app: (tx: PgTransaction) => Promise<OrgUnitMember>): Promise<OrgUnitMember> {
  const after: After = []
  const r = await rosterWrite<PlacementResult | { legacy: OrgUnitMember }, PlacementLookup>(tx, {
    app: async (t) => ({ legacy: await app(t) }),
    prepare: (on) => lookupPlacement(data.orgUnitId, data.userKeycloakId, { needAccount: true }, on),
    kernel: async (kw, look) => placeInKernel(kw, look, data, 'upsert', after),
  })
  if ('legacy' in r) return r.legacy
  await followUp(after, tx)
  const row =
    r.membershipId === null
      ? null
      : await readMember(r.membershipId, tx).catch((err: unknown) => {
          console.error(`[roster] the written membership could not be read back (code read_back_failed, ${errorToken(err)}); the write stands`)
          return null
        })
  return row ?? { id: r.membershipId ?? '', org_unit_id: data.orgUnitId, user_keycloak_id: data.userKeycloakId, ...r.held }
}

/** addOrgUnitMemberIfAbsent: never changes an existing row. True when a row was inserted. */
export async function portAddMemberIfAbsent(tx: PgTransaction | undefined, data: AddOrgUnitMemberData, app: (tx: PgTransaction) => Promise<boolean>): Promise<boolean> {
  const after: After = []
  const r = await rosterWrite<PlacementResult | { legacy: boolean }, PlacementLookup>(tx, {
    app: async (t) => ({ legacy: await app(t) }),
    prepare: (on) => lookupPlacement(data.orgUnitId, data.userKeycloakId, { needAccount: true }, on),
    kernel: async (kw, look) => placeInKernel(kw, look, data, 'if_absent', after),
  })
  if ('legacy' in r) return r.legacy
  await followUp(after, tx)
  return r.inserted
}

/**
 * An anchor row written on its own (createOrgUnit, deleteOrgUnit): `app` runs `app` behind the fence; `kernel` refuses with the code that names
 * the writer to use instead. No kernel call is made, so no signed-in request is needed to be told.
 */
export async function portAnchorWrite<T>(tx: PgTransaction | undefined, refuse: 'use_create_committee' | 'use_delete_committee', app: (tx: PgTransaction) => Promise<T>): Promise<T> {
  return rosterWrite<T, undefined>(tx, {
    app,
    noKernelCall: true,
    kernel: async () => {
      throw new RosterPortError(refuse)
    },
  })
}

/** removeOrgUnitMember: every live placement of the person in the unit ends NOW (a removal takes effect at once). */
export async function portRemoveMember(tx: PgTransaction | undefined, unitId: string, subject: string, app: (tx: PgTransaction) => Promise<void>): Promise<void> {
  const after: After = []
  await rosterWrite<void, PlacementLookup>(tx, {
    app,
    prepare: (on) => lookupPlacement(unitId, subject, { needAccount: false }, on),
    kernel: async (kw, look) => {
      if (look.person === null) return
      let ended = 0
      for (const m of look.live) {
        try {
          await kw.endMembership(m.membershipId, { now: true, endReason: 'removed' })
          ended++
        } catch (err) {
          // a later placement refused after an earlier one was ended: the removal is part done, so it is NOT a refusal that ended nothing (the caller
          // keeps what it wrote for the removal and the answer says `outcomeUnknown`)
          if (ended > 0 && err instanceof KernelWriteError && !err.outcomeUnknown) throw new KernelWriteError(err.code, err.status, { problem: err.problem, outcomeUnknown: true })
          throw err
        }
      }
      // also when nothing was live any more: a repeated call is how a projection that failed after an earlier removal is retried
      after.push(projectAfter(look.person.personId, unitId))
    },
  })
  await followUp(after, tx)
}

// ---- offices ----------------------------------------------------------------------------------------------------------------

export interface CreateRoleInput {
  orgUnitId: string
  name: string
  electionMethod: 'helios' | 'poll' | 'manual'
  isElected: boolean
  gracePeriodDays: number
}

/** createRole: an office is a seat of the unit (its own bundle role is made by the kernel). `app` is the legacy SQL. */
export async function portCreateRole(data: CreateRoleInput, app: (tx: PgTransaction) => Promise<CommitteeRole>): Promise<CommitteeRole> {
  return rosterWrite<CommitteeRole, { bodyId: string; orgUnitId: string }>(undefined, {
    app,
    prepare: async () => {
      const unit = await unitIdFor(data.orgUnitId)
      if (unit === null) throw new RosterPortError('unit_not_in_kernel')
      return unit
    },
    kernel: async (kw, unit) => {
      const fillMode = fillModeOf(data.electionMethod)
      const grace = graceDaysOf(data.gracePeriodDays).value
      const s = await kw.createSeat(unit.bodyId, {
        orgUnitId: unit.orgUnitId,
        title: data.name.trim().slice(0, 200) || '-',
        seatKind: 'office',
        fillMode,
        voting: false,
        holderCardinality: 'single',
        graceDays: grace,
      })
      return { id: s.id, org_unit_id: data.orgUnitId, name: data.name, election_method: electionMethodOf(fillMode), is_elected: isElectedOf(fillMode), grace_period_days: grace }
    },
  })
}

interface SeatRef {
  seatId: string
  state: string
  appUnitId: string | null
}

async function seatOf(roleId: string): Promise<SeatRef> {
  const r = await rosterRead({}, async (tx) => {
    const rows = (await tx`
      SELECT s.seat_id, s.state, u.app_unit_id FROM idt.seat s JOIN idt.org_unit u ON u.org_unit_id = s.org_unit_id
       WHERE (s.seat_id = ${roleId} OR s.app_seat_id = ${roleId}) AND s.seat_kind = 'office' LIMIT 1`) as unknown as { seat_id: string; state: string; app_unit_id: string | null }[]
    return rows[0] ?? null
  })
  if (r === null) throw new RosterPortError('office_unknown')
  return { seatId: r.seat_id, state: r.state, appUnitId: r.app_unit_id }
}

export interface CreateAssignmentInput {
  roleId: string
  userKeycloakId: string
  startDate: Date
  endDate: Date
  assignedByKeycloakId: string
  heliosElectionId: string | null
}

interface TenurePrep {
  seat: SeatRef
  person: { personId: string } | null
  account: KcAccount | null
  unit: { bodyId: string; orgUnitId: string } | null
  /** the tenure a hand-over ends: null when there is none (or it is not in the model any more) */
  predecessor: { endedOn: string | null } | null
}

/** The lookups of a tenure write (before the lock): the office, the person (or their account), the unit, and, for a hand-over, the predecessor's end. */
async function prepareTenure(data: CreateAssignmentInput, predecessorId: string | null): Promise<TenurePrep> {
  const seat = await seatOf(data.roleId)
  if (seat.state !== 'active') throw new RosterPortError('office_retired')
  const person = await rosterRead({}, async (tx) => {
    const rows = (await tx`SELECT person_id FROM idt.person WHERE idp_subject = ${data.userKeycloakId}`) as unknown as { person_id: string }[]
    return rows[0] ? { personId: rows[0].person_id } : null
  })
  const account = person === null ? await portDeps.kcAccount(data.userKeycloakId) : null
  const unit = seat.appUnitId === null ? null : await unitIdFor(seat.appUnitId)
  const predecessor =
    predecessorId === null
      ? null
      : await rosterRead({}, async (tx) => {
          const rows = (await tx`SELECT ended_on::text AS ended_on FROM idt.tenure WHERE tenure_id = ${predecessorId}::uuid AND seat_id = ${seat.seatId}::uuid`) as unknown as { ended_on: string | null }[]
          return rows[0] ? { endedOn: rows[0].ended_on } : null
        })
  return { seat, person, account, unit, predecessor }
}

/**
 * The kernel writes of a tenure: the person (ensured when idt does not know them), then the tenure. `succession` is ALWAYS sent: an omitted flag means
 * TRUE on the real kernel (services/kernel-api/src/handlers/roster.ts `succession ?? true`). `true` ends the open predecessor in the same transaction; `false` ends nobody
 * (an open tenure then meets the database's own constraint, a loud refusal and never a silent cut).
 */
async function startTenureInKernel(kw: KernelWrites, p: TenurePrep, data: CreateAssignmentInput, succession: boolean): Promise<RoleAssignment> {
  let personId = p.person?.personId
  if (personId === undefined) {
    if (p.account === null) throw new RosterPortError('person_unknown')
    if (!p.account.enabled) throw new RosterPortError('account_disabled')
    const e = await kw.ensurePerson({
      idpSubject: data.userKeycloakId,
      displayName: displayNameOf(p.account),
      email: usableEmail(p.account.email) ?? noEmailAddress(data.userKeycloakId),
      ...(p.unit ? { orgUnitId: p.unit.orgUnitId } : {}),
    })
    personId = e.personId
  }
  const helios = data.heliosElectionId
  const basis: RosterBasis | undefined = helios === null ? undefined : isUuid(helios) ? { kind: 'election', ref: helios } : { kind: 'election', note: String(helios).slice(0, 500) }
  const w = await kw.startTenure(p.seat.seatId, {
    personId,
    startsOn: ymd(data.startDate),
    plannedEndOn: ymd(data.endDate),
    source: helios === null ? 'appointment' : 'election',
    ...(helios !== null && isUuid(helios) ? { mandateBeschlussRef: helios } : {}),
    ...(basis ? { basis } : {}),
    succession,
  })
  return {
    id: w.id,
    role_id: data.roleId,
    user_keycloak_id: data.userKeycloakId,
    start_date: data.startDate,
    end_date: data.endDate,
    status: 'active' as const,
    assigned_by_keycloak_id: actorSubject() ?? data.assignedByKeycloakId,
    helios_election_id: helios,
    created_at: new Date(),
  }
}

/** createAssignment: the office is taken up (a tenure). A retired office is refused here, because the reads still resolve one. */
export async function portCreateAssignment(data: CreateAssignmentInput, app: (tx: PgTransaction) => Promise<RoleAssignment>): Promise<RoleAssignment> {
  return rosterWrite<RoleAssignment, TenurePrep>(undefined, {
    app,
    prepare: () => prepareTenure(data, null),
    kernel: (kw, p) => startTenureInKernel(kw, p, data, false),
  })
}

/** What a hand-over needs to know about the seat (read before the lock). */
interface ReplacePrep extends TenurePrep {
  today: string
  /** the seat's tenure with no end date (the kernel's succession ends exactly this one), or null */
  open: { tenureId: string; startsOn: string; /** planned end + the seat's grace days: the last day his rights run; null with no planned end */ effectiveEnd: string | null } | null
}

async function prepareReplace(data: CreateAssignmentInput, existing: RoleAssignment | null): Promise<ReplacePrep> {
  const p = await prepareTenure(data, existing === null ? null : existing.id)
  const seen = await rosterRead({}, async (tx) => {
    const today = ((await tx`SELECT current_date::text AS d`) as unknown as { d: string }[])[0]!.d
    const rows = (await tx`
      SELECT t.tenure_id::text AS tenure_id, t.starts_on::text AS starts_on, (t.planned_end_on + s.grace_days)::text AS effective_end
        FROM idt.tenure t JOIN idt.seat s ON s.seat_id = t.seat_id
       WHERE t.seat_id = ${p.seat.seatId}::uuid AND t.ended_on IS NULL`) as unknown as { tenure_id: string; starts_on: string; effective_end: string | null }[]
    return { today, open: rows[0] ? { tenureId: rows[0].tenure_id, startsOn: rows[0].starts_on, effectiveEnd: rows[0].effective_end } : null }
  })
  return { ...p, ...seen }
}

const dayBefore = (day: string): string => ymd(new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000))

/**
 * The refusals of a new tenure that are known before anything is asked of the kernel. Asked before the predecessor is closed as its own write, so
 * that a start that would be refused for one of them closes nobody.
 */
function refuseKnownBeforehand(p: TenurePrep, data: CreateAssignmentInput): void {
  if (actorSubject() === data.userKeycloakId) throw new RosterPortError('self_grant')
  if (p.person !== null) return
  if (p.account === null) throw new RosterPortError('person_unknown')
  if (!p.account.enabled) throw new RosterPortError('account_disabled')
}

/**
 * Gives an office to another person (or renews the same one) in ONE step. `app`: nothing is written here, the caller runs today's two calls
 * (archive the holder, create the successor) in today's order. `kernel`: the holder before and the holder after change in the kernel's own
 * transaction (`succession: true` ends the open predecessor the day before the new start), so the holder is never gone while the successor is refused
 * (same_day_restart, a fresh login, self_grant): a refusal leaves the old holder exactly as he was.
 *
 * The predecessor's end is the day before the new start, or the last day of his own term (planned end plus grace) when that is earlier:
 *   * the seat's open tenure (the one a succession would end) is read together with the day his rights end (planned end + grace);
 *   * when that day lies before the day before the new start, the predecessor is closed FIRST on that day, `term_end` (an own kernel write; his rights are
 *     exactly what they were), and the new tenure starts with `succession: false`. When the new start is on or before the day after it, the succession
 *     is the right thing and only shortens him. A tenure with no planned end is handed over by succession.
 *   * an open tenure that is neither the holder the caller named nor a lapsed one is somebody else's (a future holder already recorded, a holder the
 *     caller did not read): it is refused (`holder_not_replaceable`, 409), never cut short.
 * The close of a lapsed predecessor is its own kernel write. What is known to refuse the start (oneself; for a person the model does not
 * hold yet, a missing or switched-off account) is refused
 * before it, and a fresh login is asked for before it, because the kernel asks it for the close as well. When the start is refused for another
 * reason afterwards, the predecessor stays closed on his own last day, which changes nobody's rights.
 *
 * What the dates mean (kernel mode):
 *   * the new start lies in the FUTURE: the old holder stays held until the day before (or until his own end, when that is earlier); the successor is
 *     not held yet. The groups of neither person change today (the reconcile reads the tenures held now); nothing runs the reconcile on the start day.
 *   * the new start lies in the PAST (after the day the predecessor started): the predecessor ends retroactively the day before it. A start on or
 *     before the day the predecessor started is the kernel's `same_day_restart` (409).
 *   * the holder the caller read already has an end date (`ended_on` set): the succession does not find him. A start after that day is a plain start
 *     (he retires on his own date); a start on or before it would overlap him and is refused here, before any write, as `holder_not_replaceable` (409).
 *   * the same person renewed: the old tenure is closed (`succeeded`) and a new one opens; the same rules apply.
 */
export async function portReplaceHolder(existing: RoleAssignment | null, data: CreateAssignmentInput, appReplace: () => Promise<RoleAssignment>): Promise<RoleAssignment> {
  const done = await rosterWrite<{ app: true } | { assignment: RoleAssignment }, ReplacePrep>(undefined, {
    app: async () => ({ app: true as const }),
    prepare: () => prepareReplace(data, existing),
    kernel: async (kw, p) => {
      const start = ymd(data.startDate)
      if (p.predecessor !== null && p.predecessor.endedOn !== null && start <= p.predecessor.endedOn) throw new RosterPortError('holder_not_replaceable', { endedOn: p.predecessor.endedOn })
      let succession = false
      const open = p.open
      if (open !== null) {
        const isHolder = existing !== null && open.tenureId === existing.id
        const lapsed = open.effectiveEnd !== null && open.effectiveEnd < p.today
        if (!isHolder && !lapsed) throw new RosterPortError('holder_not_replaceable', { startsOn: open.startsOn })
        if (open.effectiveEnd === null || dayBefore(start) <= open.effectiveEnd) succession = true
        else {
          refuseKnownBeforehand(p, data)
          await kw.endTenure(open.tenureId, { endedOn: open.effectiveEnd, endReason: 'term_end' })
        }
      }
      return { assignment: await startTenureInKernel(kw, p, data, succession) }
    },
  })
  return 'app' in done ? appReplace() : done.assignment
}

const END_REASON: Record<ArchiveReason, 'term_end' | 'resigned' | 'removed'> = {
  expired: 'term_end',
  resigned: 'resigned',
  removed: 'removed',
  recalled: 'removed',
}

/**
 * archiveAssignment: the tenure ends NOW (a removal act), by its id. A tenure without a planned end can be ended too (the legacy refusal for
 * NULL dates is a limit of the old table). A recall writes RECALLED_BASIS_NOTE as the basis note, so the history reads recalled, not removed.
 * `app` is the legacy SQL (it runs on the transaction that holds the lock).
 */
export async function portEndAssignment(
  tx: PgTransaction | undefined,
  assignment: RoleAssignment,
  reason: ArchiveReason,
  app: (tx: PgTransaction) => Promise<void>,
  afterEnd?: () => Promise<void>,
): Promise<void> {
  const after: After = []
  await rosterWrite<void, undefined>(tx, {
    app,
    kernel: async (kw) => {
      await kw.endTenure(assignment.id, { now: true, endReason: END_REASON[reason], ...(reason === 'recalled' ? { basis: { kind: 'paper' as const, note: RECALLED_BASIS_NOTE } } : {}) })
      if (afterEnd) after.push(afterEnd)
    },
  })
  await runAfter(after)
}

/** scheduleNotifications: the reminder rows reference a legacy assignment; a tenure has none, and the schema keeps role_assignment_id NOT NULL. In kernel mode nothing is scheduled (one log line, no personal data). */
export async function portScheduleNotifications(app: (tx: PgTransaction) => Promise<void>): Promise<void> {
  let kernel = false
  await rosterWrite<void, undefined>(undefined, {
    app,
    noKernelCall: true,
    kernel: async () => {
      kernel = true
    },
  })
  if (kernel) console.info('[roster] term reminders are not scheduled in kernel mode (the reminder table has no tenure reference)')
}
