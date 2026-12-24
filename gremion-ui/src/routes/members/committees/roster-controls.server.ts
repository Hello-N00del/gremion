// What the members pages ask about the kernel roster (user management). While the roster is kept in the app nothing here applies and no right is asked:
// the pages answer by the old roles alone. A source that cannot be read counts as `app`.
import { can } from '$lib/rights/can'
import { rosterIsKernel } from '$lib/server/governance/committee-route'
import { ACT_RIGHTS } from '$lib/server/members-admin/act-rights'

export interface RosterControls {
  /** add and remove members, give and take offices */
  editRoster: boolean
  /** edit what an office may do */
  editRoles: boolean
  /** rename and move the committee */
  editStructure: boolean
  /** there only when the committee may not be deleted, nor its services set up again, by this person */
  editUnit?: false
}

/** The roster controls of one committee for the signed-in person, or null while the roster is kept in the app. */
export async function rosterControls(userId: string, unitId: string): Promise<RosterControls | null> {
  if (!(await rosterIsKernel())) return null
  const who = { id: userId }
  const [editRoster, editRoles, editStructure] = await Promise.all([
    can(who, ACT_RIGHTS.rosterEdit, { unit: unitId }),
    can(who, ACT_RIGHTS.officeBundle, { unit: unitId }),
    can(who, ACT_RIGHTS.unitEdit, { unit: unitId }),
  ])
  // renaming, moving, deleting and setting the services up again ask one right
  return { editRoster, editRoles, editStructure, ...(editStructure ? {} : { editUnit: false as const }) }
}

/** Of `units`, those the person manages the structure of: a move needs that right over the new parent too. */
export async function structureManaged<U extends { id: string }>(userId: string, units: readonly U[]): Promise<U[]> {
  const may = await Promise.all(units.map((u) => can({ id: userId }, ACT_RIGHTS.unitEdit, { unit: u.id })))
  return units.filter((_, i) => may[i])
}

/** Does the person administer the members of this committee (kernel roster only)? */
export async function administersUnit(userId: string, unitId: string): Promise<boolean> {
  return (await rosterIsKernel()) && (await can({ id: userId }, ACT_RIGHTS.rosterEdit, { unit: unitId }))
}
