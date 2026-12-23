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
}

/** The roster controls of one committee for the signed-in person, or null while the roster is kept in the app. */
export async function rosterControls(userId: string, unitId: string): Promise<RosterControls | null> {
  if (!(await rosterIsKernel())) return null
  const who = { id: userId }
  const [editRoster, editRoles] = await Promise.all([can(who, 'idt.membership.manage', { unit: unitId }), can(who, 'idt.role.manage', { unit: unitId })])
  return { editRoster, editRoles }
}

/** Does the person administer the members of this committee (kernel roster only)? */
export async function administersUnit(userId: string, unitId: string): Promise<boolean> {
  return (await rosterIsKernel()) && (await can({ id: userId }, 'idt.membership.manage', { unit: unitId }))
}
