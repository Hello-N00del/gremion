import { error } from '@sveltejs/kit'
import type { PageServerLoad } from './$types'
import { Role } from '$lib/auth'
import type { SessionUser } from '$lib/auth/types'
import { checkRight } from '$lib/rights'
import { listOrgUnits, type OrgUnit } from '$lib/server/governance/org-units-db'
import { m } from '$lib/i18n/paraglide/messages.js'

export interface WizardCommittee {
  id: string
  name: string
}

export const load: PageServerLoad = async (event) => {
  const session = await event.locals.auth()
  const user = session?.user as SessionUser | undefined
  if (!user || !(await checkRight(event, user, { right: 'elections.view', scope: 'customer', legacy: Role.Member, site: 'modules/elections/app/routes/elections/new/+page.server.ts#load:load:1', module: 'elections' }))) {
    error(403, 'Forbidden')
  }
  // the empty form names no committee yet: open to whoever may create in some committee. The create request asks for the named one.
  if (!(await checkRight(event, user, { right: 'elections.create', scope: 'any-unit', legacy: [Role.CouncilAdmin, Role.ITAdmin], site: 'modules/elections/app/routes/elections/new/+page.server.ts#load:load:2', module: 'elections' }))) {
    error(403, m['elections.onlyCouncilAdminsIt']())
  }

  let orgUnits: readonly OrgUnit[] = []
  try {
    orgUnits = await listOrgUnits()
  } catch {
    orgUnits = []
  }

  const shaped: WizardCommittee[] = orgUnits.map((u) => ({
    id: u.id,
    name: u.name,
  }))

  return { committees: shaped }
}
