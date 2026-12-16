// modules/handover/app/lib/server/handover/kernel-reads.ts
//
// What the turnover proposals read from the roster (not another module's data): the assignments of the roles a track
// is bound to, the members of the units it is bound to with the end of their term, and the display names of the
// people (the identity provider's cache).
//
// TWO SOURCES, one answer, by the customer's roster flag (`roster.source`):
//   app     the legacy tables (role_assignments, org_unit_members), exactly as before the roster moved: those rows carry
//           start dates and every status, which the proposals read.
//   kernel  the roster port (getRosterFacts): who holds an office NOW and the end of the term, and who is a member with
//           an end of membership. An office is held until its planned end plus the grace period, so a holder in grace is
//           listed; a person whose office ended at once (an end now, a recall) is no holder and is not proposed. The
//           port has no start date and no row id for a holder: the end date is `endedOn`, else `plannedEndOn`, a row id
//           is made here, and the successor (the person who takes over the day after an end that was set) is read from
//           the roster of that day. A successor who starts later than the day after the end is not found: named
//           difference, the proposal then names no incoming person.
//           A LATE handover stays proposed (the pinned rule of proposal.ts): an office that ended by date (planned end plus
//           grace, or an end that was set and has passed) is no holder any more, so it comes from the history of the unit
//           (reason `expired`), with its start and end day. The history rows that app mode archives at once (`removed`,
//           `resigned`, `recalled`) are no late handover and are left out, and so is an office that was filled again (a holder
//           of the office now, or a later history row of it): app mode archives the predecessor's row at the assignment.
//           Residual: a current holder who was erased from the roster is not visible to the port, so the earlier term of
//           that office still shows as a late handover. Named difference: the incoming person of such a
//           late handover is not looked up in kernel mode (the proposal then names none).
//
// Dates come back as YYYY-MM-DD text, never as Date (no time zone can move a day), and a missing date stays null:
// start_date and end_date are nullable since the kernel's migration 0010. A failing read throws: "no proposals"
// would be a wrong answer that looks like a right one.
import { getDb } from '$lib/server/db'
import { listHistory } from '$lib/server/governance/governance-db'
import { getDisplayNameResolver } from '$lib/server/identity/display-names'
import { getRollout } from '$lib/server/rollout'
import { getRosterFacts } from '$lib/server/roster/read'
import { addDays } from './days'
import { allOffices, knownPeopleOf, type KnownPerson } from './roster-reads'

export type { KnownPerson } from './roster-reads'

export interface RoleAssignmentRow {
  id: string
  roleId: string
  userId: string
  startDate: string | null
  endDate: string | null
}

export interface UnitMemberRow {
  orgUnitId: string
  userId: string
  termEnd: string | null
}

const kernelMode = async (): Promise<boolean> => (await getRollout('roster.source')) === 'kernel'

/** Noon UTC of a day: whatever time zone the database reads a date in, it is that day. */
const noonOf = (day: string): Date => new Date(`${day}T12:00:00.000Z`)

/** A date column the port returns (a Date at midnight UTC, or the text of the day) as YYYY-MM-DD. */
const dayText = (d: Date | string): string => (typeof d === 'string' ? d.slice(0, 10) : d.toISOString().slice(0, 10))

const endOf = (h: { endedOn: string | null; plannedEndOn: string | null }): string | null => h.endedOn ?? h.plannedEndOn

/**
 * Every assignment of the given roles. App mode: whatever its status (an assignment that ended is the late handover).
 * Kernel mode: every holder of the offices now (see the header), each successor of an end that was set, and the offices
 * that ended by date (late handovers, from the history).
 */
export async function roleAssignmentsOfRoles(roleIds: readonly string[]): Promise<RoleAssignmentRow[]> {
  if (roleIds.length === 0) return []
  if (await kernelMode()) return kernelRoleAssignments(roleIds)
  return legacyRoleAssignments(roleIds)
}

async function kernelRoleAssignments(roleIds: readonly string[]): Promise<RoleAssignmentRow[]> {
  const wanted = new Set(roleIds)
  const unitOf = new Map((await allOffices()).filter((o) => wanted.has(o.id)).map((o) => [o.id, o.orgUnitId]))
  const units = [...new Set(unitOf.values())]
  const rows: RoleAssignmentRow[] = []
  const rowId = (seatId: string, userId: string, start: string | null, end: string | null) => `${seatId}:${userId}:${start ?? ''}:${end ?? ''}`
  for (const unitId of units) {
    const holders = (await getRosterFacts(unitId)).holders.filter((h) => unitOf.get(h.seatId) === unitId)
    const key = (h: { seatId: string; userId: string; endedOn: string | null; plannedEndOn: string | null }) => `${h.seatId}\u0000${h.userId}\u0000${endOf(h) ?? ''}`
    const already = new Set(holders.map(key))
    for (const h of holders) rows.push({ id: rowId(h.seatId, h.userId, null, endOf(h)), roleId: h.seatId, userId: h.userId, startDate: null, endDate: endOf(h) })
    // an end that was set (a planned end has no successor: the roster refuses a second holder of a single seat) names the day
    // the successor starts: the roster of that day shows them
    const days = [...new Set(holders.flatMap((h) => (h.endedOn === null ? [] : [h.endedOn])))]
    for (const day of days) {
      const next = addDays(day, 1)
      const later = await getRosterFacts(unitId, noonOf(next))
      for (const s of later.holders) {
        if (unitOf.get(s.seatId) !== unitId || already.has(key(s))) continue
        if (!holders.some((h) => h.seatId === s.seatId && h.endedOn === day && h.userId !== s.userId)) continue
        rows.push({ id: rowId(s.seatId, s.userId, next, endOf(s)), roleId: s.seatId, userId: s.userId, startDate: next, endDate: endOf(s) })
      }
    }
    // the late handovers: offices that ended by date and are history now (a person erased from the roster has no subject: no row).
    // An office that has a later tenure is no late handover: app mode archives the predecessor's row when the office is filled
    // again (the same person re-elected included), and the single-seat constraint of the roster means a held seat, or a later
    // history row of it, always comes after an ended tenure. A later tenure is a holder of the office now or a history row that
    // starts after this one, whatever its reason (an office removed at once after the refill leaves no late handover either).
    const history = (await listHistory(unitId)).filter((e) => wanted.has(e.role_id) && unitOf.get(e.role_id) === unitId)
    const heldNow = new Set(holders.map((h) => h.seatId))
    for (const e of history) {
      if (e.ended_reason !== 'expired' || e.user_keycloak_id === null || heldNow.has(e.role_id)) continue
      const start = dayText(e.start_date)
      if (history.some((o) => o.role_id === e.role_id && dayText(o.start_date) > start)) continue
      const end = dayText(e.end_date)
      rows.push({ id: rowId(e.role_id, e.user_keycloak_id, start, end), roleId: e.role_id, userId: e.user_keycloak_id, startDate: start, endDate: end })
    }
  }
  return rows
}

async function legacyRoleAssignments(roleIds: readonly string[]): Promise<RoleAssignmentRow[]> {
  return getDb()<RoleAssignmentRow[]>`
    SELECT id::text                                AS "id",
           role_id::text                           AS "roleId",
           user_keycloak_id                        AS "userId",
           to_char(start_date, 'YYYY-MM-DD')       AS "startDate",
           to_char(end_date, 'YYYY-MM-DD')         AS "endDate"
      FROM role_assignments
     WHERE role_id = ANY(${[...roleIds]}::uuid[])
     ORDER BY end_date NULLS LAST, id`
}

/** The members of the given units that have an end of term (kernel mode: an end of membership). */
export async function unitMembersWithTerm(orgUnitIds: readonly string[]): Promise<UnitMemberRow[]> {
  if (orgUnitIds.length === 0) return []
  if (await kernelMode()) {
    const perUnit = await Promise.all(orgUnitIds.map(async (orgUnitId) => ({ orgUnitId, facts: await getRosterFacts(orgUnitId) })))
    return perUnit
      .flatMap(({ orgUnitId, facts }) => facts.members.flatMap((m) => (m.validUntil === null ? [] : [{ orgUnitId, userId: m.userId, termEnd: m.validUntil }])))
      .sort((a, b) => (a.termEnd !== b.termEnd ? (a.termEnd < b.termEnd ? -1 : 1) : a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0))
  }
  return getDb()<UnitMemberRow[]>`
    SELECT org_unit_id::text                       AS "orgUnitId",
           user_keycloak_id                        AS "userId",
           to_char(term_end, 'YYYY-MM-DD')         AS "termEnd"
      FROM org_unit_members
     WHERE org_unit_id = ANY(${[...orgUnitIds]}::uuid[])
       AND term_end IS NOT NULL
     ORDER BY term_end, user_keycloak_id`
}

/** Everybody the roster knows (a member of at least one unit) with their units: the people a signatory can be picked from. */
export async function knownPeople(limit = 2000): Promise<KnownPerson[]> {
  return knownPeopleOf(limit)
}

/** The display name of each person (a person the identity provider does not know is mapped to their id). */
export async function displayNamesOf(userIds: readonly string[]): Promise<Map<string, string>> {
  if (userIds.length === 0) return new Map()
  return getDisplayNameResolver().resolveMany(userIds)
}

export interface KernelReads {
  roleAssignments(roleIds: readonly string[]): Promise<RoleAssignmentRow[]>
  unitMembers(orgUnitIds: readonly string[]): Promise<UnitMemberRow[]>
  displayNames(userIds: readonly string[]): Promise<Map<string, string>>
}

export const kernelReads: KernelReads = {
  roleAssignments: roleAssignmentsOfRoles,
  unitMembers: unitMembersWithTerm,
  displayNames: displayNamesOf,
}
