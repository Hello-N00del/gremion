import type { PageServerLoad } from './$types'
import { error } from '@sveltejs/kit'
import { Role, hasRole } from '$lib/auth'
import { visibleUnitIds } from '$lib/server/handover/access'

// Placeholder of the handover page: it answers a signed-in member only and tells the page how much of the
// module the person may see (the scope as a count, never the unit ids). The track list replaces it; the gate on
// the person and the scope read stay. The module gate itself (config.modules.handover) is applied before this
// load runs, by the page-access hook.
export const load: PageServerLoad = async ({ locals }) => {
  const session = await locals.auth()
  const user = session?.user
  if (!user || !hasRole(user.roles, Role.Member)) throw error(403, 'Forbidden')
  const scope = await visibleUnitIds({ id: user.id, roles: user.roles })
  return { admin: scope.admin, unitCount: scope.unitIds.length }
}
