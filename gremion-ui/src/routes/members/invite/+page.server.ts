import type { PageServerLoad } from './$types'
import { INVITE_LIFESPAN_SECONDS } from '$lib/server/members-admin/invite-store'
import type { RoleOut } from '$lib/server/members-admin/roles'
import { managedUnits, readApi } from '../roles/rights-load.server'
import { inviteGate } from './invite-gate.server'

// The invite form: the committees the person may invite into and, for someone who manages the whole organisation, the roles
// that belong to no committee. The offices and roles of a committee are read by the form once one is chosen.
export const load: PageServerLoad = async ({ locals, fetch }) => {
  const user = await inviteGate(locals, 'page:members/invite')
  const { customerWide, units } = await managedUnits(user, 'idt.invite.send')
  let customerRoles: { key: string; labelDe: string; labelEn: string }[] = []
  if (customerWide) {
    // the right to read roles is its own: without it the invitation works, just without these
    const roles = await readApi<RoleOut[]>(fetch, '/api/rights/roles')
    if (roles.ok) customerRoles = roles.data.filter((r) => r.scope === 'customer' && r.grantable).map((r) => ({ key: r.key, labelDe: r.labelDe, labelEn: r.labelEn }))
  }
  return { units, customerWide, customerRoles, lifespanSeconds: INVITE_LIFESPAN_SECONDS }
}
