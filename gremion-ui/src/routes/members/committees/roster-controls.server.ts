// What the members pages ask about the kernel roster (user management). While the roster is kept in the app nothing here applies and no right is asked:
// the pages answer by the old roles alone. A source that cannot be read counts as `app`.
import { can } from '$lib/rights/can'
import { getRollout } from '$lib/server/rollout'

async function rosterIsKernel(): Promise<boolean> {
  try {
    return (await getRollout('roster.source')) === 'kernel'
  } catch {
    return false
  }
}

export interface RosterControls {
  /** add and remove members, give and take offices */
  editRoster: boolean
  /** edit what an office may do */
  editRoles: boolean
  /** rename and move the committee */
  editStructure: boolean
}

/** The roster controls of one committee for the signed-in person, or null while the roster is kept in the app. */
export async function rosterControls(userId: string, unitId: string): Promise<RosterControls | null> {
  if (!(await rosterIsKernel())) return null
  const who = { id: userId }
  const [editRoster, editRoles, editStructure] = await Promise.all([
    can(who, 'idt.membership.manage', { unit: unitId }),
    can(who, 'idt.role.manage', { unit: unitId }),
    can(who, 'idt.structure.manage', { unit: unitId }),
  ])
  return { editRoster, editRoles, editStructure }
}

/** Of `units`, those the person manages the structure of: a move needs that right over the new parent too. */
export async function structureManaged<U extends { id: string }>(userId: string, units: readonly U[]): Promise<U[]> {
  const may = await Promise.all(units.map((u) => can({ id: userId }, 'idt.structure.manage', { unit: u.id })))
  return units.filter((_, i) => may[i])
}

/** Does the person administer the members of this committee (kernel roster only)? */
export async function administersUnit(userId: string, unitId: string): Promise<boolean> {
  return (await rosterIsKernel()) && (await can({ id: userId }, 'idt.membership.manage', { unit: unitId }))
}
