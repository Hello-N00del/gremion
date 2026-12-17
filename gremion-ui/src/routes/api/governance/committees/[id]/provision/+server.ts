// src/routes/api/governance/committees/[id]/provision/+server.ts
import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { Role } from '$lib/auth/types'
import type { SessionUser } from '$lib/auth/types'
import { checkRight } from '$lib/rights/check'
import { getOrgUnit } from '$lib/server/governance/org-units-db'
import { provisionOrgUnit } from '$lib/server/governance/provisioning/orchestrator'
import { writeAuditEntry } from '$lib/server/audit-db'
import { malformedIdResponse } from '$lib/server/governance/route-ids'
import { forbidden } from '$lib/server/governance/committee-route'
import { m } from '$lib/i18n/paraglide/messages.js'

/** POST /api/governance/committees/[id]/provision — manual retry/reconcile. */
export const POST: RequestHandler = async (event) => {
  const { params, locals } = event
  const session = await locals.auth()
  const user = session?.user as SessionUser | undefined
  if (!user) return forbidden()
  const malformedId = malformedIdResponse(params.id)
  if (malformedId) return malformedId
  if (!(await checkRight(event, user, { right: 'idt.structure.manage', scope: { unit: params.id }, legacy: Role.CouncilAdmin, site: 'gremion-ui/src/routes/api/governance/committees/[id]/provision/+server.ts#POST:POST:1', module: 'kernel', mode: 'with-roster' }))) {
    return forbidden()
  }
  const unit = await getOrgUnit(params.id)
  if (!unit) return json({ success: false, error: 'Not found' }, { status: 404 })

  const report = await provisionOrgUnit(params.id)
  await writeAuditEntry({
    userId: user.id, field: 'org_unit.provision',
    oldValue: null, newValue: `${params.id}:${report.overall}`
  })
  // K2#7: the retry only succeeded when the report says so (207 + success:false
  // otherwise, as the committee DELETE answers); `data` stays the report.
  if (report.overall !== 'ok') {
    return json(
      { success: false, error: m['api.provisioningIncompleteIndividualServices'](), data: report },
      { status: 207 },
    )
  }
  return json({ success: true, data: report })
}
