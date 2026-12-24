// What the members pages ask about the kernel roster (user management). While the roster is kept in the app nothing here applies and no right is asked:
// the pages answer by the old roles alone. A source that cannot be read counts as `app`.
import { can } from '$lib/rights/can'
import { ACT_RIGHTS } from '$lib/server/members-admin/act-rights'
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
  /** there only when the committee may not be deleted, nor its services set up again, by this person */
  editUnit?: false
}

/** The roster controls of one committee for the signed-in person, or null while the roster is kept in the app. */
export async function rosterControls(userId: string, unitId: string): Promise<RosterControls | null> {
  if (!(await rosterIsKernel())) return null
  const who = { id: userId }
  const [editRoster, editRoles, editUnit] = await Promise.all([
    can(who, ACT_RIGHTS.rosterEdit, { unit: unitId }),
    can(who, ACT_RIGHTS.officeBundle, { unit: unitId }),
    can(who, ACT_RIGHTS.unitEdit, { unit: unitId }),
  ])
  return { editRoster, editRoles, ...(editUnit ? {} : { editUnit: false as const }) }
}

/** Does the person administer the members of this committee (kernel roster only)? */
export async function administersUnit(userId: string, unitId: string): Promise<boolean> {
  return (await rosterIsKernel()) && (await can({ id: userId }, ACT_RIGHTS.rosterEdit, { unit: unitId }))
}
