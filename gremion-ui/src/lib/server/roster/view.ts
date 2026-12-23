// How a row of the kernel model (`idt.*`) is read as a legacy roster row (user management, U6). Pure: the
// SQL that selects the rows is in read.ts. Every mapping here is total: a value this build does not know
// maps to the most restrictive legacy reading and never throws, because a roster read that throws on a
// kernel value (initiative_lead was the case that showed it) takes the whole page down.
import type { MembershipType } from '$lib/server/governance/org-units-db'
import type { ArchiveReason } from '$lib/server/governance/governance-db'

/** The same marker the erasure writes into role_assignments.assigned_by_keycloak_id. */
export const ASSIGNED_BY_ERASED = 'erased'
/** The assigner of an office that no signed-in person assigned (a backfilled or system-written tenure). */
export const ASSIGNED_BY_SYSTEM = 'system'

/**
 * The reverse participation map: elected_member -> elected, employee -> employee, and everything else
 * (non_voting_helper, initiative_member, initiative_lead, an unknown kind) -> unelected. The voting flag
 * is a row column of its own and is not read from the kind.
 */
export function legacyMembershipType(participationKind: string): MembershipType {
  if (participationKind === 'elected_member') return 'elected'
  if (participationKind === 'employee') return 'employee'
  return 'unelected'
}

/**
 * A direct election reads as `helios`, every other way of filling a seat as `manual`. The backfill folds the
 * legacy methods helios and poll into direct_election, so `poll` cannot be told apart again: a named difference.
 */
export function electionMethodOf(fillMode: string): 'helios' | 'poll' | 'manual' {
  return fillMode === 'direct_election' ? 'helios' : 'manual'
}

export function isElectedOf(fillMode: string): boolean {
  return fillMode === 'direct_election'
}

/**
 * A closed tenure as the reason of a history row. `recalled` is not a tenure end reason: the backfill keeps
 * it as a roster_change entry of the tenure whose note code is `recalled` (whatever its kind), which the caller passes as `recalled`. A tenure that lapsed with its grace
 * period was never ended by anyone (end reason NULL): it expired.
 */
export function endedReasonOf(endReason: string | null, recalled: boolean): ArchiveReason {
  if (recalled) return 'recalled'
  switch (endReason) {
    case 'resigned':
      return 'resigned'
    case 'removed':
    case 'data_correction':
      return 'removed'
    default:
      return 'expired'
  }
}

/** assigned_by_keycloak_id of a tenure: the assigning person's subject, the erasure marker, or system. */
export function assignedByOf(createdByKind: string, assignerSubject: string | null): string {
  if (createdByKind !== 'person') return ASSIGNED_BY_SYSTEM
  return assignerSubject ?? ASSIGNED_BY_ERASED
}
