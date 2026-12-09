// modules/handover/app/lib/server/handover/kernel-reads.ts
//
// What the turnover proposals read from the kernel's core tables (not another module's data): the assignments of
// the roles a track is bound to (role_assignments), the members of the units it is bound to with the end of their
// term (org_unit_members.term_end), and the display names of the people (the identity provider's cache).
//
// Dates come back as YYYY-MM-DD text, never as Date (no time zone can move a day), and a missing date stays null:
// start_date and end_date are nullable since the kernel's migration 0010. A failing read throws: "no proposals"
// would be a wrong answer that looks like a right one.
import { getDb } from '$lib/server/db'
import { getDisplayNameResolver } from '$lib/server/identity/display-names'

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

/** Every assignment of the given roles, whatever its status (an assignment that ended is the late handover). */
export async function roleAssignmentsOfRoles(roleIds: readonly string[]): Promise<RoleAssignmentRow[]> {
  if (roleIds.length === 0) return []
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

/** The members of the given units that have an end of term. */
export async function unitMembersWithTerm(orgUnitIds: readonly string[]): Promise<UnitMemberRow[]> {
  if (orgUnitIds.length === 0) return []
  return getDb()<UnitMemberRow[]>`
    SELECT org_unit_id::text                       AS "orgUnitId",
           user_keycloak_id                        AS "userId",
           to_char(term_end, 'YYYY-MM-DD')         AS "termEnd"
      FROM org_unit_members
     WHERE org_unit_id = ANY(${[...orgUnitIds]}::uuid[])
       AND term_end IS NOT NULL
     ORDER BY term_end, user_keycloak_id`
}

export interface KnownPerson {
  userId: string
  /** The org units the person belongs to. */
  unitIds: string[]
}

/** Everybody the roster knows (a member of at least one unit) with their units: the people a signatory can be picked from. */
export async function knownPeople(limit = 2000): Promise<KnownPerson[]> {
  return getDb()<KnownPerson[]>`
    SELECT user_keycloak_id                              AS "userId",
           array_agg(DISTINCT org_unit_id::text)         AS "unitIds"
      FROM org_unit_members
     GROUP BY user_keycloak_id
     ORDER BY user_keycloak_id
     LIMIT ${limit}`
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
