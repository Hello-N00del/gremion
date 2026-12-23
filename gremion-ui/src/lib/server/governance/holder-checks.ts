// Who may hold an office (user management, U10b item 7 of the plan): the checks an assignment runs before anything is written.
//
//   holder_not_member     the holder must be an active member of the committee
//   holder_not_elected    an office that is filled by election (`is_elected`, the value the roster port returns: in kernel mode it follows the election
//                         method, so a manual office reads as not elected) takes an `elected` member only
//   election_unknown      a Helios election the assignment names must be an election of THIS committee. The elections module answers (its server
//                         function, through the provider seam); when the module is off or cannot answer, the election is refused, never accepted silently
import { getDataProvider } from '../modules/runtime-registry'
import { moduleStateForCurrentTenant } from '../module-gate'
import { errorToken } from '../roster/error-token'
import type { OrgUnitMember } from './org-units-db'
import type { CommitteeRole } from './governance-db'

export type HolderRefusal = 'holder_not_member' | 'holder_not_elected'

/** `null` when the holder may hold the office, else the stable code of the refusal. `members` are the live members of the committee. */
export function holderRefusal(role: Pick<CommitteeRole, 'is_elected'>, holder: string, members: readonly Pick<OrgUnitMember, 'user_keycloak_id' | 'membership_type'>[]): HolderRefusal | null {
  const m = members.find((x) => x.user_keycloak_id === holder)
  if (!m) return 'holder_not_member'
  if (role.is_elected && m.membership_type !== 'elected') return 'holder_not_elected'
  return null
}

/** Is `heliosElectionId` an election of the committee `unitId`? false when the elections module is not served (its effective state, so an unreadable one refuses too), absent or cannot answer. */
export async function electionBelongsToUnit(heliosElectionId: string, unitId: string): Promise<boolean> {
  if (!(await moduleStateForCurrentTenant('elections')).served) return false
  const provider = getDataProvider('elections:org-unit-of-election')
  if (!provider) return false
  try {
    return (await provider(heliosElectionId)) === unitId
  } catch (err) {
    // refused all the same, and seen: by class and code, never the message
    console.error(`[holder-checks] the election could not be looked up (code election_lookup_failed, ${errorToken(err)})`)
    return false
  }
}
