import type { PageServerLoad } from './$types'
import { hasRole, Role } from '$lib/auth'
import type { SessionUser } from '$lib/auth/types'
import { listMembers } from '$lib/server/members/member-view'
import { can } from '$lib/rights/can'
import { rightsModeOf } from '$lib/rights/mode'
import { getRollout } from '$lib/server/rollout'

// The page links to the invite pages for who may use them, once the roster is in the kernel: before that they are not served.
async function mayInvite(user: { id: string }): Promise<boolean> {
  try {
    return (await getRollout('roster.source')) === 'kernel' && (await can({ id: user.id }, 'idt.invite.send', 'any-unit'))
  } catch (err) {
    console.error(`[members] the invite links are left out (${err instanceof Error ? err.name : 'error'})`)
    return false
  }
}

// The account switch: the status route asks the old role while the rights mode is `shadow` (a mode that cannot be read counts as that), and the
// right itself once it is `decide`.
async function switchRefused(userId: string): Promise<boolean> {
  try {
    if ((await rightsModeOf('kernel')) !== 'decide') return false
  } catch (err) {
    console.error(`[members] the account switches are not told apart (${err instanceof Error ? err.name : 'error'})`)
    return false
  }
  return !(await can({ id: userId }, 'idt.person.manage', 'customer'))
}

// WI-4B unified Mitglieder loader. No group-based 403: every signed-in member
// reaches /members; admins (Vorstand / IT-Team) get the everyone-incl-invited
// admin list, basic members get placed + active people only. The friendly
// Member projection guarantees zero Keycloak/UUID/group-id leakage.
export const load: PageServerLoad = async ({ locals }) => {
  const session = await locals.auth()
  const user = session?.user as SessionUser | undefined
  const isAdmin = !!user && (hasRole(user.roles, Role.CouncilAdmin) || hasRole(user.roles, Role.ITAdmin))
  // R29-F104-KTWIN (D-3): the basic view hides memberships of committee_only
  // units the viewer is not in.
  const viewer = user ? { id: user.id, roles: user.roles ?? [] } : null
  const actor = user && isAdmin ? { id: user.id, roles: user.roles ?? [], preferredUsername: user.preferredUsername } : undefined
  const members = await listMembers({ adminView: isAdmin, viewer, actor })
  const limits = actor && (await switchRefused(actor.id)) ? { mayToggle: false as const } : {}
  return { members, isAdmin, ...limits, ...(user && (await mayInvite(user)) ? { canInvite: true } : {}) }
}
