// Types of the roster port's read side (user management, U6).
//
// The legacy row types (OrgUnitMember, CommitteeRole, RoleAssignment, RoleAssignmentHistory) stay where they
// are, in governance/org-units-db.ts and governance-db.ts: the port returns exactly those shapes in both
// modes. They are imported here as types only, so this folder never creates a runtime import cycle with them.

/** What the people of one unit look like at one moment, in one call (quorum, elections, handover). */
export interface RosterFacts {
  /** Subjects (Keycloak ids) of the members who vote. */
  voting: string[]
  /** Subjects of the members who do not vote. */
  nonVoting: string[]
  /** Every member once: the subject and the end of the membership (YYYY-MM-DD), null while it is open. */
  members: { userId: string; validUntil: string | null }[]
  /** Every office that is held now (a holder in grace included). `seatId` is the legacy role id. */
  holders: RosterHolder[]
}

export interface RosterHolder {
  seatId: string
  userId: string
  /** The planned end has passed and the grace period still runs. */
  inGrace: boolean
  /** YYYY-MM-DD */
  plannedEndOn: string | null
  /** YYYY-MM-DD: an end that was set, in the future or at once. */
  endedOn: string | null
}

/**
 * The customer's kernel model cannot be read: the schema, a table, a column or the liveness function the
 * port needs is missing. Thrown in kernel mode instead of an empty answer: "nobody is placed" would take
 * rights away silently. The database error is the `cause`.
 */
export class KernelRosterUnavailableError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'KernelRosterUnavailableError'
  }
}
