import type { LayoutServerLoad } from './$types'
import { hasRole, Role } from '$lib/auth'
import type { SessionUser } from '$lib/auth/types'
import { checkRight } from '$lib/rights/check'
import { memberAdminData } from '$lib/server/members-admin/terms'
import { redirect } from '@sveltejs/kit'

// WI-4B: the unified /members surface is open to every signed-in member. Non-
// admins get the basic view (placed + active people, no admin chrome); admins
// (Vorstand / IT-Team) additionally get the management view. We keep the
// sign-in gate but no longer 403 non-admins — `isAdmin` selects the view.
export const load: LayoutServerLoad = async ({ locals, url }) => {
  const session = await locals.auth()
  const user = session?.user as SessionUser | undefined
  // The old gate admits as it always did. Once the roster is in the kernel, a committee admin without that role is admitted by the right as well.
  if (!user || !(await checkRight({ locals }, user, { right: 'idt.members.view', scope: 'any-unit', legacy: Role.Member, site: 'gremion-ui/src/routes/members/+layout.server.ts#layout:load:1', module: 'kernel', mode: 'legacy-or-can' }))) throw redirect(303, '/auth/login')

  const isAdmin = hasRole(user.roles, Role.CouncilAdmin) || hasRole(user.roles, Role.ITAdmin)
  // The member administration of the kernel roster; nothing while the roster is kept in the app. The page's address is read only for an administrator,
  // so choosing a person loads this part again and not the member list.
  return { user, isAdmin, ...(await memberAdminData(user, () => url.searchParams.get('member'))) }
}
