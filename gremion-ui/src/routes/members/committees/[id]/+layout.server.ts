import type { LayoutServerLoad } from './$types'
import { Role } from '$lib/auth'
import type { SessionUser } from '$lib/auth/types'
import { checkRight } from '$lib/rights/check'
import { administersUnit } from '../roster-controls.server'
import { redirect, error } from '@sveltejs/kit'
import { getOrgUnit, isMemberOf } from '$lib/server/governance/org-units-db'
import { canSeeOrgUnit, seesAllGovernance } from '$lib/server/governance/visibility'
import { requireCommitteeId } from '$lib/server/governance/route-ids'

// The committee's own page, without the pages below it (minutes, resolutions).
const OWN_PAGE = '/members/committees/[id]'

export const load: LayoutServerLoad = async ({ params, locals, route }) => {
  const session = await locals.auth()
  const user = session?.user as SessionUser | undefined
  // The old gate admits as it always did. Once the roster is in the kernel, this committee's admin without that role is admitted by the right as well.
  if (!user || !(await checkRight({ locals }, user, { right: 'idt.members.view', scope: { unit: params.id }, legacy: Role.Member, site: 'gremion-ui/src/routes/members/committees/[id]/+layout.server.ts#layout:load:1', module: 'kernel', mode: 'legacy-or-can' }))) throw redirect(303, '/auth/login')

  // A malformed id names no unit: 404 before the store sees it (the driver would answer 500).
  requireCommitteeId(params.id)

  const committee = await getOrgUnit(params.id)
  if (!committee) throw error(404, 'Committee not found')

  // R29-F104-KTWIN (kernel twin of F1-FIX-04 / S3#33, operator decision D-3): a
  // committee_only unit is visible only to its members and CouncilAdmins. The
  // gate sits HERE so every nested loader (roster, protokolle, beschluesse,
  // protocol detail) inherits it through `await parent()`. 404, not 403, so the
  // unit's existence is not confirmed -- the same answer
  // GET /api/governance/committees/[id]/members gives.
  const viewer = { id: user.id, roles: user.roles ?? [] }
  const isUnitMember = seesAllGovernance(viewer) ? false : await isMemberOf(params.id, user.id)
  // The admin of this committee sees its roster page. The pages below it keep the rule above alone.
  if (!canSeeOrgUnit(viewer, committee, isUnitMember) && !(route?.id === OWN_PAGE && (await administersUnit(user.id, params.id)))) throw error(404, 'Committee not found')

  return {
    committee,
    // Breadcrumb: hide the route-folder segment "committees" and show the
    // committee name in place of the UUID. Inherited by every nested route
    // under /members/committees/[id]/* (protokolle, beschluesse, ...).
    crumbOverrides: {
      committees: null,
      [params.id]: committee.name,
    },
  }
}
