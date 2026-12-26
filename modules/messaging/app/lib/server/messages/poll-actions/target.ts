// Whether a poll in this room may be set to enter its date into the calendar, and why not. The one place that
// decides it: the dialog asks before it offers the choice, and creating the poll asks again.
import { hasRole, Role } from '$lib/auth'
import type { SessionUser } from '$lib/auth/types'
import { isMemberOf } from '$lib/server/governance/org-units-db'
import { unitIdsHolding } from '$lib/server/governance/provisioning/ledger'
import { moduleStateForCurrentTenant } from '$lib/server/module-gate'

export type MeetingRefusal = 'forbidden' | 'no_committee' | 'not_member' | 'module_off'

/** The committee the date would be entered for: one that holds the room and that the person belongs to. Throws
 *  where that cannot be found out. */
export async function meetingTarget(user: SessionUser, roomId: string): Promise<{ unitId: string } | { refused: MeetingRefusal }> {
  // as for creating an event by hand
  if (!hasRole(user.roles, Role.Member)) return { refused: 'forbidden' }
  const units = await unitIdsHolding('matrix', roomId)
  if (units.length === 0) return { refused: 'no_committee' }
  let unitId: string | undefined
  for (const id of units) {
    if (await isMemberOf(id, user.id)) {
      unitId = id
      break
    }
  }
  if (unitId === undefined) return { refused: 'not_member' }
  const calendar = await moduleStateForCurrentTenant('calendar')
  if (!calendar.served) {
    // a switch that cannot be read is not off
    if (calendar.reason === 'unavailable') throw new Error('whether the calendar is switched on cannot be read')
    return { refused: 'module_off' }
  }
  return { unitId }
}
