import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { Role } from '$lib/auth/types'
import type { SessionUser } from '$lib/auth/types'
import { checkRight } from '$lib/rights/check'
import { listHistory } from '$lib/server/governance/governance-db'
import { getOrgUnit, isMemberOf } from '$lib/server/governance/org-units-db'
import { canSeeOrgUnit } from '$lib/server/governance/visibility'
import { malformedIdResponse } from '$lib/server/governance/route-ids'
import { forbidden } from '$lib/server/governance/committee-route'
import { m } from '$lib/i18n/paraglide/messages.js'

export const GET: RequestHandler = async (event) => {
  const { params, locals } = event
  const session = await locals.auth()
  const user = session?.user as SessionUser | undefined
  if (!user) return forbidden()
  const malformedId = malformedIdResponse(params.id)
  if (malformedId) return malformedId
  // legacy-or-can, not with-roster: a person who reads today still reads in both modes (an unplaced realm member would lose the read under can() alone)
  if (!(await checkRight(event, user, { right: 'idt.members.view', scope: { unit: params.id }, legacy: Role.Member, site: 'gremion-ui/src/routes/api/governance/committees/[id]/history/+server.ts#GET:GET:1', module: 'kernel', mode: 'legacy-or-can' }))) {
    return forbidden()
  }

  const unit = await getOrgUnit(params.id)
  if (!unit) return json({ success: false, error: 'Not found' }, { status: 404 })

  // R29-F104-KTWIN (kernel twin of F1-FIX-04 / S3#33, operator decision D-3): a
  // committee_only unit's membership history goes only to its members and
  // CouncilAdmins; the same 404 as for a missing unit, so its existence does
  // not leak.
  const isMember = await isMemberOf(params.id, user.id)
  if (!canSeeOrgUnit(user, unit, isMember)) {
    return json({ success: false, error: 'Not found' }, { status: 404 })
  }

  const history = await listHistory(params.id)
  const isAdmin = await checkRight(event, user, { right: 'idt.audit.read', scope: { unit: params.id }, legacy: Role.CouncilAdmin, site: 'gremion-ui/src/routes/api/governance/committees/[id]/history/+server.ts#GET:GET:2', module: 'kernel', mode: 'with-roster' })
  const canSeePersonal = isMember || isAdmin

  const filtered = history.map((h) => ({
    ...h,
    user_keycloak_id: h.user_keycloak_id === null
      ? m['api.deletedMember']()
      : canSeePersonal ? h.user_keycloak_id : '[redacted]'
  }))

  return json({ success: true, data: filtered })
}
