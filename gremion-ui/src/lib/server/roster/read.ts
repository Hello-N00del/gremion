// The roster port, read side (user management, U6; design: "Roster port (U6 reads, U10a writes)").
//
// The legacy read functions of governance/org-units-db.ts and governance/governance-db.ts keep their names,
// parameters and return types. Per call they ask `getRollout('roster.source')`: `app` runs today's SQL,
// `kernel` runs the readers below, which answer the same legacy shapes from the kernel model (`idt.*`). Callers
// never see a kernel id: units are the legacy org_units.id (idt.org_unit.app_unit_id), offices the legacy
// committee_roles.id (idt.seat.app_seat_id, else the seat id for an office created after the cutover), people
// the Keycloak subject (idt.person.idp_subject).
//
// RULES the readers share:
//   * One liveness rule. A membership is live by idt.is_live(valid_from, valid_until, ended_at). An office is
//     HELD by the same predicate over (starts_on, end, ended_at) where the end is the tenure's ended_on, else its
//     planned end plus the seat's grace days: the instant the derived grant of the office stops. "End now"
//     (ended_at) is gone at once; a planned end today is held until the end of the day. A tenure that started
//     and is no longer held is history; one that has not started is neither.
//   * With `at` the rule cannot go through idt.is_live (it reads the database clock): the same comparisons are
//     written out against `at`, and the integration test proves both agree at "now".
//   * A person with no subject (erased) cannot be named to a legacy caller: out of lists and counts, `null` in history.
//   * idt allows several live kinds of one person in one unit, the legacy roster one row: lists dedupe, counts
//     count persons.
//   * A unit without a legacy id is skipped. A failed read, and a customer without the kernel model, THROW.
//   * Not carried by the kernel model (named differences, see the unit's notes): the legacy row ids of members
//     and assignments (membership_id and tenure_id take their place), `poll` as an election method, and the
//     legacy term dates the backfill keeps only as notes.
import { getDb } from '../db'
import { getRollout } from '../rollout'
import type { MembershipType, OrgUnitMember } from '../governance/org-units-db'
import type { CommitteeRole, RoleAssignment, RoleAssignmentHistory } from '../governance/governance-db'
import { rosterRead, type IdOptions } from './ids'
import type { RosterFacts } from './types'
import { ASSIGNED_BY_ERASED, assignedByOf, electionMethodOf, endedReasonOf, isElectedOf, legacyMembershipType } from './view'

type Opts = IdOptions

/**
 * The note a recalled office holder's tenure carries in idt.roster_change (basis_note, an exact string). The backfill writes it,
 * the history read below recognises it: ONE constant, so the writer and the reader cannot drift apart.
 */
export const RECALLED_BASIS_NOTE = 'recalled'

// ---- one rule, written once (aliases: m membership, u org_unit, p person, s seat, t tenure) -------------------

/** Is the membership `m` live, now or at `at`. */
function memberLive(tx: Parameters<Parameters<typeof rosterRead>[1]>[0], at: Date | undefined) {
  if (at === undefined) return tx`idt.is_live(m.valid_from, m.valid_until, m.ended_at)`
  const a = at.toISOString()
  return tx`(m.valid_from <= ${a}::timestamptz::date
             AND (m.valid_until IS NULL OR m.valid_until >= ${a}::timestamptz::date)
             AND (m.ended_at IS NULL OR m.ended_at > ${a}::timestamptz))`
}

/** Is the tenure `t` of seat `s` held (grace included), now or at `at`. */
function tenureHeld(tx: Parameters<Parameters<typeof rosterRead>[1]>[0], at: Date | undefined) {
  if (at === undefined) return tx`idt.is_live(t.starts_on, coalesce(t.ended_on, t.planned_end_on + s.grace_days), t.ended_at)`
  const a = at.toISOString()
  return tx`(t.starts_on <= ${a}::timestamptz::date
             AND (coalesce(t.ended_on, t.planned_end_on + s.grace_days) IS NULL OR coalesce(t.ended_on, t.planned_end_on + s.grace_days) >= ${a}::timestamptz::date)
             AND (t.ended_at IS NULL OR t.ended_at > ${a}::timestamptz))`
}

/** Is a held tenure in its grace period: the planned end has passed and the grace days still run. */
function tenureInGrace(tx: Parameters<Parameters<typeof rosterRead>[1]>[0], at: Date | undefined) {
  if (at === undefined) return tx`(t.planned_end_on IS NOT NULL AND t.planned_end_on < current_date AND current_date <= t.planned_end_on + s.grace_days)`
  const a = at.toISOString()
  return tx`(t.planned_end_on IS NOT NULL AND t.planned_end_on < ${a}::timestamptz::date AND ${a}::timestamptz::date <= t.planned_end_on + s.grace_days)`
}

/**
 * The mandate reference of tenure `t` (the election it came from) as text. Its own fragment: a column name that holds a German
 * word inside a longer SQL literal would count as German text in the hard-coded-German ratchet (a lone snake_case name does not).
 */
function mandateRef(tx: Parameters<Parameters<typeof rosterRead>[1]>[0]) {
  return tx`t.mandate_beschluss_ref::text`
}

// ---- members ----------------------------------------------------------------------------------------------------

interface MemberRow {
  id: string
  org_unit_id: string
  user_keycloak_id: string
  participation_kind: string
  term_start: Date | null
  term_end: Date | null
  voting: boolean
  joined_at: Date
}

export function kernelListOrgUnitMembers(orgUnitId: string, opts: Opts = {}): Promise<readonly OrgUnitMember[]> {
  return rosterRead(opts, async (tx) => {
    const rows = await tx<MemberRow[]>`
      SELECT * FROM (
        SELECT DISTINCT ON (m.person_id)
               m.membership_id AS id, u.app_unit_id AS org_unit_id, p.idp_subject AS user_keycloak_id,
               m.participation_kind, m.valid_from AS term_start, m.valid_until AS term_end, m.voting, m.created_at AS joined_at
          FROM idt.membership m
          JOIN idt.org_unit u ON u.org_unit_id = m.org_unit_id
          JOIN idt.person p ON p.person_id = m.person_id AND p.idp_subject IS NOT NULL
         WHERE u.app_unit_id = ${orgUnitId} AND ${memberLive(tx, undefined)}
         ORDER BY m.person_id, m.voting DESC, m.valid_from, m.membership_id) one
      ORDER BY joined_at, id`
    return rows.map(({ participation_kind, ...r }): OrgUnitMember => ({ ...r, membership_type: legacyMembershipType(participation_kind) as MembershipType }))
  })
}

export function kernelIsMemberOf(orgUnitId: string, subject: string, opts: Opts = {}): Promise<boolean> {
  return rosterRead(opts, async (tx) => {
    const rows = await tx`
      SELECT 1 FROM idt.membership m
        JOIN idt.org_unit u ON u.org_unit_id = m.org_unit_id
        JOIN idt.person p ON p.person_id = m.person_id
       WHERE u.app_unit_id = ${orgUnitId} AND p.idp_subject = ${subject} AND ${memberLive(tx, undefined)}
       LIMIT 1`
    return rows.length > 0
  })
}

export function kernelOrgUnitIdsForUser(subject: string, opts: Opts = {}): Promise<readonly string[]> {
  return rosterRead(opts, async (tx) => {
    const rows = await tx<{ org_unit_id: string }[]>`
      SELECT DISTINCT u.app_unit_id AS org_unit_id
        FROM idt.membership m
        JOIN idt.org_unit u ON u.org_unit_id = m.org_unit_id AND u.app_unit_id IS NOT NULL
        JOIN idt.person p ON p.person_id = m.person_id
       WHERE p.idp_subject = ${subject} AND ${memberLive(tx, undefined)}`
    return rows.map((r) => r.org_unit_id)
  })
}

/**
 * EVERY unit in which the person has a membership, whatever its state: live, still to start, lapsed by date, or ended. It is not
 * the live read above: the removal of a person from the external systems (erasure, removeUserEverywhere) must reach each place
 * they were ever placed, and the external add is made at placement time whatever the start date, so a membership that has not
 * started (or whose term has run out without anyone queueing a removal) still leaves access behind.
 */
export function kernelAllOrgUnitIdsForUser(subject: string, opts: Opts = {}): Promise<readonly string[]> {
  return rosterRead(opts, async (tx) => {
    const rows = await tx<{ org_unit_id: string }[]>`
      SELECT DISTINCT u.app_unit_id AS org_unit_id
        FROM idt.membership m
        JOIN idt.org_unit u ON u.org_unit_id = m.org_unit_id AND u.app_unit_id IS NOT NULL
        JOIN idt.person p ON p.person_id = m.person_id
       WHERE p.idp_subject = ${subject}`
    return rows.map((r) => r.org_unit_id)
  })
}

export function kernelOrgUnitIdsForUsers(subjects: readonly string[], opts: Opts = {}): Promise<ReadonlyMap<string, readonly string[]>> {
  const byUser = new Map<string, string[]>(subjects.map((s) => [s, []]))
  if (subjects.length === 0) return Promise.resolve(byUser)
  return rosterRead(opts, async (tx) => {
    const rows = await tx<{ user_keycloak_id: string; org_unit_id: string }[]>`
      SELECT DISTINCT p.idp_subject AS user_keycloak_id, u.app_unit_id AS org_unit_id
        FROM idt.membership m
        JOIN idt.org_unit u ON u.org_unit_id = m.org_unit_id AND u.app_unit_id IS NOT NULL
        JOIN idt.person p ON p.person_id = m.person_id
       WHERE p.idp_subject = ANY(${[...subjects]}::text[]) AND ${memberLive(tx, undefined)}`
    for (const r of rows) byUser.get(r.user_keycloak_id)?.push(r.org_unit_id)
    return byUser
  })
}

export function kernelOrgUnitIdsWithOfficesForUser(subject: string, opts: Opts = {}): Promise<readonly string[]> {
  return rosterRead(opts, async (tx) => {
    const rows = await tx<{ org_unit_id: string }[]>`
      SELECT u.app_unit_id AS org_unit_id
        FROM idt.membership m
        JOIN idt.org_unit u ON u.org_unit_id = m.org_unit_id AND u.app_unit_id IS NOT NULL
        JOIN idt.person p ON p.person_id = m.person_id
       WHERE p.idp_subject = ${subject} AND ${memberLive(tx, undefined)}
      UNION
      SELECT u.app_unit_id AS org_unit_id
        FROM idt.tenure t
        JOIN idt.seat s ON s.seat_id = t.seat_id AND s.seat_kind = 'office'
        JOIN idt.org_unit u ON u.org_unit_id = s.org_unit_id AND u.app_unit_id IS NOT NULL
        JOIN idt.person p ON p.person_id = t.person_id
       WHERE p.idp_subject = ${subject} AND ${tenureHeld(tx, undefined)}`
    return rows.map((r) => r.org_unit_id)
  })
}

export function kernelMemberCounts(opts: Opts = {}): Promise<ReadonlyMap<string, number>> {
  return rosterRead(opts, async (tx) => {
    const rows = await tx<{ org_unit_id: string; count: string }[]>`
      SELECT u.app_unit_id AS org_unit_id, count(DISTINCT m.person_id)::text AS count
        FROM idt.membership m
        JOIN idt.org_unit u ON u.org_unit_id = m.org_unit_id AND u.app_unit_id IS NOT NULL
        JOIN idt.person p ON p.person_id = m.person_id AND p.idp_subject IS NOT NULL
       WHERE ${memberLive(tx, undefined)}
       GROUP BY u.app_unit_id`
    return new Map(rows.map((r) => [r.org_unit_id, Number(r.count)]))
  })
}

// ---- offices ------------------------------------------------------------------------------------------------------

interface SeatRow {
  id: string
  org_unit_id: string
  name: string
  fill_mode: string
  grace_period_days: number
}

const toRole = ({ fill_mode, ...r }: SeatRow): CommitteeRole => ({ ...r, election_method: electionMethodOf(fill_mode), is_elected: isElectedOf(fill_mode) })

export function kernelListRoles(orgUnitId: string, opts: Opts = {}): Promise<readonly CommitteeRole[]> {
  return rosterRead(opts, async (tx) => {
    const rows = await tx<SeatRow[]>`
      SELECT coalesce(s.app_seat_id, s.seat_id) AS id, u.app_unit_id AS org_unit_id, s.title AS name, s.fill_mode, s.grace_days AS grace_period_days
        FROM idt.seat s
        JOIN idt.org_unit u ON u.org_unit_id = s.org_unit_id
       WHERE u.app_unit_id = ${orgUnitId} AND s.seat_kind = 'office' AND s.state = 'active'
       ORDER BY s.title, 1`
    return rows.map(toRole)
  })
}

export function kernelGetRoleInUnit(orgUnitId: string, roleId: string, opts: Opts = {}): Promise<CommitteeRole | null> {
  return rosterRead(opts, async (tx) => {
    const rows = await tx<SeatRow[]>`
      SELECT coalesce(s.app_seat_id, s.seat_id) AS id, u.app_unit_id AS org_unit_id, s.title AS name, s.fill_mode, s.grace_days AS grace_period_days
        FROM idt.seat s
        JOIN idt.org_unit u ON u.org_unit_id = s.org_unit_id
       WHERE (s.seat_id = ${roleId} OR s.app_seat_id = ${roleId}) AND u.app_unit_id = ${orgUnitId} AND s.seat_kind = 'office'
       LIMIT 1`
    return rows[0] ? toRole(rows[0]) : null
  })
}

/** Every office name there is, retired seats included: the universe the finance group projection manages. */
export function kernelListAllRoleNames(opts: Opts = {}): Promise<readonly string[]> {
  return rosterRead(opts, async (tx) => {
    const rows = await tx<{ name: string }[]>`SELECT DISTINCT title AS name FROM idt.seat WHERE seat_kind = 'office'`
    return rows.map((r) => r.name)
  })
}

export function kernelListActiveRoleNamesForUser(subject: string, opts: Opts = {}): Promise<readonly string[]> {
  return rosterRead(opts, async (tx) => {
    const rows = await tx<{ name: string }[]>`
      SELECT s.title AS name
        FROM idt.tenure t
        JOIN idt.seat s ON s.seat_id = t.seat_id AND s.seat_kind = 'office'
        JOIN idt.person p ON p.person_id = t.person_id
       WHERE p.idp_subject = ${subject} AND ${tenureHeld(tx, undefined)}`
    return rows.map((r) => r.name)
  })
}

interface AssignmentRow {
  id: string
  role_id: string
  user_keycloak_id: string
  start_date: Date
  end_date: Date | null
  status: 'active' | 'grace'
  created_by_kind: string
  assigner_subject: string | null
  helios_election_id: string | null
  created_at: Date
}

export function kernelGetActiveAssignment(roleId: string, opts: Opts = {}): Promise<RoleAssignment | null> {
  return rosterRead(opts, async (tx) => {
    const rows = await tx<AssignmentRow[]>`
      SELECT t.tenure_id AS id, coalesce(s.app_seat_id, s.seat_id) AS role_id,
             -- an ERASED holder (no subject) still HOLDS the office: it reads as held by the erasure marker, never as vacant (a vacant office is assigned over silently)
             coalesce(p.idp_subject, ${ASSIGNED_BY_ERASED}) AS user_keycloak_id,
             t.starts_on AS start_date, coalesce(t.ended_on, t.planned_end_on) AS end_date,
             CASE WHEN ${tenureInGrace(tx, undefined)} THEN 'grace' ELSE 'active' END AS status,
             t.created_by_kind, ab.idp_subject AS assigner_subject,
             CASE WHEN t.source = 'election' THEN ${mandateRef(tx)} END AS helios_election_id, t.created_at
        FROM idt.tenure t
        JOIN idt.seat s ON s.seat_id = t.seat_id AND s.seat_kind = 'office'
        JOIN idt.person p ON p.person_id = t.person_id
        LEFT JOIN idt.person ab ON ab.person_id = t.created_by
       WHERE (s.seat_id = ${roleId} OR s.app_seat_id = ${roleId}) AND ${tenureHeld(tx, undefined)}
       ORDER BY t.starts_on DESC, t.tenure_id DESC
       LIMIT 1`
    const r = rows[0]
    if (!r) return null
    const { created_by_kind, assigner_subject, ...rest } = r
    return { ...rest, assigned_by_keycloak_id: assignedByOf(created_by_kind, assigner_subject) }
  })
}

export interface EndingOffice {
  tenureId: string
  /** the holder's Keycloak subject */
  holderId: string
  office: string
  /** the unit of the office, or its body for an office outside a unit */
  body: string
  /** YYYY-MM-DD */
  endsOn: string
}

/**
 * The offices whose term runs out from `from` to `to` (YYYY-MM-DD, both included), begun by `today`. A term runs out on its planned
 * end, or on an earlier end recorded as `term_end`; grace days do not move it. That includes a handover to a successor who takes over
 * after the planned end. An office ended by an act (resignation, removal, correction, or a successor who starts on the planned end
 * or earlier), at once or on a date, is not one, and neither is a holder's own renewal. An erased holder has no account to mail and
 * is left out.
 */
export function kernelListOfficesEnding(range: { from: string; today: string; to: string }, opts: Opts = {}): Promise<readonly EndingOffice[]> {
  return rosterRead(opts, async (tx) => {
    return tx<EndingOffice[]>`
      SELECT t.tenure_id AS "tenureId", p.idp_subject AS "holderId", s.title AS office, coalesce(u.name, b.name) AS body,
             least(t.ended_on, t.planned_end_on)::text AS "endsOn"
        FROM idt.tenure t
        JOIN idt.seat s ON s.seat_id = t.seat_id AND s.seat_kind = 'office' AND s.state = 'active'
        JOIN idt.body b ON b.body_id = s.body_id
        LEFT JOIN idt.org_unit u ON u.org_unit_id = s.org_unit_id
        JOIN idt.person p ON p.person_id = t.person_id AND p.idp_subject IS NOT NULL
       WHERE t.ended_at IS NULL AND t.starts_on <= ${range.today}::date
         AND least(t.ended_on, t.planned_end_on) BETWEEN ${range.from}::date AND ${range.to}::date
         AND (t.end_reason IS NULL OR t.end_reason = 'term_end'
              OR (t.end_reason = 'succeeded' AND t.ended_on >= t.planned_end_on
                  AND NOT EXISTS (SELECT 1 FROM idt.tenure n
                                   WHERE n.seat_id = t.seat_id AND n.person_id = t.person_id AND n.starts_on = t.ended_on + 1 AND n.ended_at IS NULL)))
       ORDER BY 5, 1`
  })
}

interface HistoryRow {
  id: string
  role_id: string
  user_keycloak_id: string | null
  start_date: Date
  end_date: Date
  end_reason: string | null
  recalled: boolean
  created_at: Date
}

export function kernelListHistory(orgUnitId: string, opts: Opts = {}): Promise<readonly RoleAssignmentHistory[]> {
  return rosterRead(opts, async (tx) => {
    const rows = await tx<HistoryRow[]>`
      SELECT t.tenure_id AS id, coalesce(s.app_seat_id, s.seat_id) AS role_id, p.idp_subject AS user_keycloak_id,
             t.starts_on AS start_date, coalesce(t.ended_on, t.planned_end_on, t.starts_on) AS end_date, t.end_reason,
             EXISTS (SELECT 1 FROM idt.roster_change rc WHERE rc.tenure_id = t.tenure_id AND rc.basis_note = ${RECALLED_BASIS_NOTE}) AS recalled,
             coalesce(t.ended_at, coalesce(t.ended_on, t.planned_end_on + s.grace_days)::timestamptz, t.updated_at) AS created_at
        FROM idt.tenure t
        JOIN idt.seat s ON s.seat_id = t.seat_id AND s.seat_kind = 'office'
        JOIN idt.org_unit u ON u.org_unit_id = s.org_unit_id
        JOIN idt.person p ON p.person_id = t.person_id
       WHERE u.app_unit_id = ${orgUnitId} AND t.starts_on <= current_date AND NOT ${tenureHeld(tx, undefined)}
         -- an office withdrawn before it started is parked on a day of 1900-1910 by the kernel (bodies/roster.ts PARKED_BEFORE) and was never held;
         -- the backfill parks a superseded record there too (a named difference: the legacy history still lists it)
         AND NOT (t.ended_at IS NOT NULL AND t.starts_on < '1911-01-01'::date)
       ORDER BY 8 DESC, t.tenure_id DESC`
    return rows.map(({ end_reason, recalled, ...r }): RoleAssignmentHistory => ({ ...r, ended_reason: endedReasonOf(end_reason, recalled) }))
  })
}

/**
 * The placements of a unit that start on a later day: the people (subject, else person id) with a membership booked, and the number of office
 * tenures booked. Neither is live yet, so the roster facts do not hold them.
 */
export function kernelPlacedLater(orgUnitId: string, opts: Opts = {}): Promise<{ members: string[]; offices: number }> {
  return rosterRead(opts, async (tx) => {
    const members = await tx<{ who: string }[]>`
      SELECT DISTINCT coalesce(p.idp_subject, p.person_id::text) AS who
        FROM idt.membership m
        JOIN idt.org_unit u ON u.org_unit_id = m.org_unit_id
        JOIN idt.person p ON p.person_id = m.person_id
       WHERE u.app_unit_id = ${orgUnitId} AND m.ended_at IS NULL AND m.valid_from > current_date AND (m.valid_until IS NULL OR m.valid_until >= m.valid_from)`
    const offices = await tx<{ n: number }[]>`
      SELECT count(*)::int AS n
        FROM idt.tenure t
        JOIN idt.seat s ON s.seat_id = t.seat_id AND s.seat_kind = 'office'
        JOIN idt.org_unit u ON u.org_unit_id = s.org_unit_id
       WHERE u.app_unit_id = ${orgUnitId} AND t.ended_at IS NULL AND t.starts_on > current_date AND (t.ended_on IS NULL OR t.ended_on >= t.starts_on)`
    return { members: members.map((r) => r.who), offices: offices[0]?.n ?? 0 }
  })
}

// ---- roster facts -------------------------------------------------------------------------------------------------

const EMPTY_FACTS = (): RosterFacts => ({ voting: [], nonVoting: [], members: [], holders: [] })

export function kernelRosterFacts(orgUnitId: string, at?: Date, opts: Opts = {}): Promise<RosterFacts> {
  return rosterRead(opts, async (tx) => {
    const members = await tx<{ user_id: string; voting: boolean; valid_until: string | null }[]>`
      SELECT p.idp_subject AS user_id, bool_or(m.voting) AS voting,
             CASE WHEN bool_or(m.valid_until IS NULL) THEN NULL ELSE to_char(max(m.valid_until), 'YYYY-MM-DD') END AS valid_until
        FROM idt.membership m
        JOIN idt.org_unit u ON u.org_unit_id = m.org_unit_id
        JOIN idt.person p ON p.person_id = m.person_id AND p.idp_subject IS NOT NULL
       WHERE u.app_unit_id = ${orgUnitId} AND ${memberLive(tx, at)}
       GROUP BY p.idp_subject
       ORDER BY p.idp_subject`
    const holders = await tx<{ seat_id: string; user_id: string; in_grace: boolean; planned_end_on: string | null; ended_on: string | null }[]>`
      SELECT coalesce(s.app_seat_id, s.seat_id) AS seat_id, p.idp_subject AS user_id,
             ${tenureInGrace(tx, at)} AS in_grace,
             to_char(t.planned_end_on, 'YYYY-MM-DD') AS planned_end_on, to_char(t.ended_on, 'YYYY-MM-DD') AS ended_on
        FROM idt.tenure t
        JOIN idt.seat s ON s.seat_id = t.seat_id AND s.seat_kind = 'office'
        JOIN idt.org_unit u ON u.org_unit_id = s.org_unit_id
        JOIN idt.person p ON p.person_id = t.person_id AND p.idp_subject IS NOT NULL
       WHERE u.app_unit_id = ${orgUnitId} AND ${tenureHeld(tx, at)}
       ORDER BY 1, p.idp_subject`
    if (members.length === 0 && holders.length === 0) return EMPTY_FACTS()
    return {
      voting: members.filter((m) => m.voting).map((m) => m.user_id),
      nonVoting: members.filter((m) => !m.voting).map((m) => m.user_id),
      members: members.map((m) => ({ userId: m.user_id, validUntil: m.valid_until })),
      holders: holders.map((h) => ({ seatId: h.seat_id, userId: h.user_id, inGrace: h.in_grace, plannedEndOn: h.planned_end_on, endedOn: h.ended_on })),
    }
  })
}

export function kernelIsVotingMember(orgUnitId: string, subject: string, at?: Date, opts: Opts = {}): Promise<boolean> {
  return rosterRead(opts, async (tx) => {
    const rows = await tx`
      SELECT 1 FROM idt.membership m
        JOIN idt.org_unit u ON u.org_unit_id = m.org_unit_id
        JOIN idt.person p ON p.person_id = m.person_id
       WHERE u.app_unit_id = ${orgUnitId} AND p.idp_subject = ${subject} AND m.voting AND ${memberLive(tx, at)}
       LIMIT 1`
    return rows.length > 0
  })
}

// ---- the two calls added by the port, answered in both modes ----------------------------------------------------

/**
 * Who sits in a unit and who holds which office, in ONE call (quorum, elections, handover read this). Kernel
 * mode answers at `at` (default now). App mode has no history to ask: it answers the legacy tables as they
 * stand, and its `validUntil` is the legacy term_end (which the legacy reads never applied and the backfill
 * keeps only as a note, so kernel mode reads null for those rows: a named difference).
 */
export async function getRosterFacts(unitId: string, at?: Date): Promise<RosterFacts> {
  if ((await getRollout('roster.source')) === 'kernel') return kernelRosterFacts(unitId, at)
  const sql = getDb()
  const members = await sql<{ user_id: string; voting: boolean; valid_until: string | null }[]>`
    SELECT user_keycloak_id AS user_id, voting, to_char(term_end, 'YYYY-MM-DD') AS valid_until
      FROM org_unit_members WHERE org_unit_id = ${unitId} ORDER BY user_keycloak_id`
  const holders = await sql<{ seat_id: string; user_id: string; in_grace: boolean; planned_end_on: string | null }[]>`
    SELECT ra.role_id AS seat_id, ra.user_keycloak_id AS user_id, ra.status = 'grace' AS in_grace, to_char(ra.end_date, 'YYYY-MM-DD') AS planned_end_on
      FROM role_assignments ra JOIN committee_roles cr ON cr.id = ra.role_id
     WHERE cr.org_unit_id = ${unitId} AND ra.status IN ('active', 'grace')
     ORDER BY ra.role_id, ra.user_keycloak_id`
  return {
    voting: members.filter((m) => m.voting).map((m) => m.user_id),
    nonVoting: members.filter((m) => !m.voting).map((m) => m.user_id),
    members: members.map((m) => ({ userId: m.user_id, validUntil: m.valid_until })),
    holders: holders.map((h) => ({ seatId: h.seat_id, userId: h.user_id, inGrace: h.in_grace, plannedEndOn: h.planned_end_on, endedOn: null })),
  }
}

/** Does `userId` vote in the unit (at `at`, kernel mode; app mode answers as the tables stand). */
export async function isVotingMember(unitId: string, userId: string, at?: Date): Promise<boolean> {
  if ((await getRollout('roster.source')) === 'kernel') return kernelIsVotingMember(unitId, userId, at)
  const rows = await getDb()`SELECT 1 FROM org_unit_members WHERE org_unit_id = ${unitId} AND user_keycloak_id = ${userId} AND voting LIMIT 1`
  return rows.length > 0
}

// ---- many units at once (a page that lists many committees reads 3 statements, not 1 + N) ----------------------------------------------

const emptyByUnit = <T>(unitIds: readonly string[]): Map<string, T[]> => new Map(unitIds.map((id) => [id, [] as T[]]))

/** The members of many units, in one read: what kernelListOrgUnitMembers answers per unit. A unit with nobody has an empty list. */
export function kernelListOrgUnitMembersMany(unitIds: readonly string[], opts: Opts = {}): Promise<ReadonlyMap<string, readonly OrgUnitMember[]>> {
  const out = emptyByUnit<OrgUnitMember>(unitIds)
  if (unitIds.length === 0) return Promise.resolve(out)
  return rosterRead(opts, async (tx) => {
    const rows = await tx<MemberRow[]>`
      SELECT * FROM (
        SELECT DISTINCT ON (u.app_unit_id, m.person_id)
               m.membership_id AS id, u.app_unit_id AS org_unit_id, p.idp_subject AS user_keycloak_id,
               m.participation_kind, m.valid_from AS term_start, m.valid_until AS term_end, m.voting, m.created_at AS joined_at
          FROM idt.membership m
          JOIN idt.org_unit u ON u.org_unit_id = m.org_unit_id
          JOIN idt.person p ON p.person_id = m.person_id AND p.idp_subject IS NOT NULL
         WHERE u.app_unit_id = ANY(${[...unitIds]}::uuid[]) AND ${memberLive(tx, undefined)}
         ORDER BY u.app_unit_id, m.person_id, m.voting DESC, m.valid_from, m.membership_id) one
      ORDER BY joined_at, id`
    for (const { participation_kind, ...r } of rows) out.get(r.org_unit_id)?.push({ ...r, membership_type: legacyMembershipType(participation_kind) as MembershipType })
    return out
  })
}

/** An office and the person who holds it now (null: vacant). An ERASED holder still holds it: the subject reads as the erasure marker. */
export interface RoleWithHolder extends CommitteeRole {
  readonly currentAssignment: RoleAssignment | null
}

/** The offices of many units with their current holders, in one read: what kernelListRoles and kernelGetActiveAssignment answer per office. */
export function kernelListRolesWithHoldersMany(unitIds: readonly string[], opts: Opts = {}): Promise<ReadonlyMap<string, readonly RoleWithHolder[]>> {
  const out = emptyByUnit<RoleWithHolder>(unitIds)
  if (unitIds.length === 0) return Promise.resolve(out)
  return rosterRead(opts, async (tx) => {
    const seats = await tx<(SeatRow & { seat_id: string })[]>`
      SELECT s.seat_id, coalesce(s.app_seat_id, s.seat_id) AS id, u.app_unit_id AS org_unit_id, s.title AS name, s.fill_mode, s.grace_days AS grace_period_days
        FROM idt.seat s
        JOIN idt.org_unit u ON u.org_unit_id = s.org_unit_id
       WHERE u.app_unit_id = ANY(${[...unitIds]}::uuid[]) AND s.seat_kind = 'office' AND s.state = 'active'
       ORDER BY s.title, 2`
    const holders = seats.length === 0
      ? []
      : await tx<(AssignmentRow & { seat_id: string })[]>`
          SELECT DISTINCT ON (s.seat_id)
                 s.seat_id, t.tenure_id AS id, coalesce(s.app_seat_id, s.seat_id) AS role_id,
                 coalesce(p.idp_subject, ${ASSIGNED_BY_ERASED}) AS user_keycloak_id,
                 t.starts_on AS start_date, coalesce(t.ended_on, t.planned_end_on) AS end_date,
                 CASE WHEN ${tenureInGrace(tx, undefined)} THEN 'grace' ELSE 'active' END AS status,
                 t.created_by_kind, ab.idp_subject AS assigner_subject,
                 CASE WHEN t.source = 'election' THEN ${mandateRef(tx)} END AS helios_election_id, t.created_at
            FROM idt.tenure t
            JOIN idt.seat s ON s.seat_id = t.seat_id AND s.seat_kind = 'office'
            JOIN idt.person p ON p.person_id = t.person_id
            LEFT JOIN idt.person ab ON ab.person_id = t.created_by
           WHERE s.seat_id = ANY(${seats.map((x) => x.seat_id)}::uuid[]) AND ${tenureHeld(tx, undefined)}
           ORDER BY s.seat_id, t.starts_on DESC, t.tenure_id DESC`
    const heldBy = new Map(holders.map((h) => [h.seat_id, h]))
    for (const { seat_id, ...seat } of seats) {
      const h = heldBy.get(seat_id)
      let currentAssignment: RoleAssignment | null = null
      if (h) {
        const { seat_id: _s, created_by_kind, assigner_subject, ...rest } = h
        currentAssignment = { ...rest, assigned_by_keycloak_id: assignedByOf(created_by_kind, assigner_subject) }
      }
      out.get(seat.org_unit_id)?.push({ ...toRole(seat), currentAssignment })
    }
    return out
  })
}
