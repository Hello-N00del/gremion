import { error } from '@sveltejs/kit'
import { hasRole, Role } from '$lib/auth'
import type { SessionUser } from '$lib/auth/types'
import { readConfig } from '$lib/server/config'
import { heliosBase } from '$lib/server/elections/helios-client'
import type { PageServerLoad } from './$types'
import { m } from '$lib/i18n/paraglide/messages.js'

export const load: PageServerLoad = async ({ locals }) => {
  const session = await locals.auth()
  const user = session?.user as SessionUser | undefined
  if (!user || (!hasRole(user.roles, Role.CouncilAdmin) && !hasRole(user.roles, Role.ITAdmin))) {
    error(403, m['elections.onlyCouncilAdminsMay']())
  }

  const config = readConfig()
  const trackedUuids = config.elections?.tracked_uuids ?? []
  const heliosAdminUrl = `${heliosBase()}/helios`

  return {
    trackedUuids,
    heliosAdminUrl,
  }
}
