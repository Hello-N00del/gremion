import { error } from '@sveltejs/kit'
import { Role } from '$lib/auth'
import type { SessionUser } from '$lib/auth/types'
import { checkRight } from '$lib/rights'
import { readConfig } from '$lib/server/config'
import { heliosBase } from '$lib/server/elections/helios-client'
import type { PageServerLoad } from './$types'
import { m } from '$lib/i18n/paraglide/messages.js'

export const load: PageServerLoad = async (event) => {
  const session = await event.locals.auth()
  const user = session?.user as SessionUser | undefined
  // the settings of the voting service belong to the whole customer, not to one committee
  if (!user || !(await checkRight(event, user, { right: 'elections.manage', scope: 'customer', legacy: [Role.CouncilAdmin, Role.ITAdmin], site: 'modules/elections/app/routes/elections/manage/+page.server.ts#load:load:1', module: 'elections' }))) {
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
