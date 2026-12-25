// src/routes/members/committees/[id]/folder/+server.ts
import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { Role } from '$lib/auth/types'
import type { SessionUser } from '$lib/auth/types'
import { checkRight } from '$lib/rights/check'
import { folderCanCarry } from '$lib/governance/folder-name'
import { getOrgUnit } from '$lib/server/governance/org-units-db'
import { attachSubsystem } from '$lib/server/governance/provisioning/orchestrator'
import { getResource, keepResourceDue } from '$lib/server/governance/provisioning/ledger'
import { filesService, isArchived } from '$lib/server/governance/committee-folder'
import { forbidden, recordNewAudit, refuse, rosterSource, sourceUnreadable, withWarnings } from '$lib/server/governance/committee-route'
import { malformedIdResponse } from '$lib/server/governance/route-ids'
import { originRefusal } from '$lib/server/security/csrf-origin-guard'
import { m } from '$lib/i18n/paraglide/messages.js'

/**
 * POST /members/committees/[id]/folder — give a committee its files folder. A repeat does no harm: one committee, one folder.
 *
 * The committee page calls it. It sits under the page, not under /api/governance, because it is no part of the published API contract; so it asks
 * for the origin of the request itself.
 *
 * Everything that can refuse comes first: attachSubsystem stores the wish and the ledger row before it calls the file server, and from then on the
 * provisioning worker carries the row. The answer is the folder's own result: `created`, or `later` (207) where it is not finished and the
 * worker takes it up again.
 */
export const POST: RequestHandler = async (event) => {
  const { params, locals } = event
  const foreign = originRefusal(event)
  if (foreign) return foreign
  const session = await locals.auth()
  const user = session?.user as SessionUser | undefined
  if (!user) return forbidden()
  const malformedId = malformedIdResponse(params.id)
  if (malformedId) return malformedId
  if (!(await checkRight(event, user, { right: 'idt.structure.manage', scope: { unit: params.id }, legacy: Role.CouncilAdmin, site: 'gremion-ui/src/routes/members/committees/[id]/folder/+server.ts#POST:POST:1', module: 'kernel', mode: 'with-roster' }))) {
    return forbidden()
  }
  const unit = await getOrgUnit(params.id)
  if (!unit) return json({ success: false, error: 'Not found' }, { status: 404 })
  // isArchived takes a source it cannot read for the app roster, which knows no archive: that is for showing a page, not for this write
  if ((await rosterSource()) === null) return sourceUnreadable()
  if (await isArchived(params.id)) return refuse('committee_archived', 409, { error: m['members.admin.committee.folder.archived']() })

  const files = await filesService(locals)
  if (files.state === 'off') return refuse('files_off', 409, { error: m['members.admin.committee.folder.module_off']() })
  if (files.state === 'unreadable') return refuse('files_unreadable', 503, { error: m['members.admin.committee.folder.unavailable']() })

  // a folder that is there keeps its name (nextcloud-subsystem.ts followUnitName); only a new one is named after the committee
  const existing = await getResource(params.id, 'nextcloud')
  if (!existing?.external_id && !folderCanCarry(unit.name)) return refuse('folder_name', 400, { error: m['members.admin.committee.folder.bad_name']() })

  // a row the worker has given up after its 24 hours gets them anew, so that `later` below is true
  await keepResourceDue(params.id, 'nextcloud')
  const report = await attachSubsystem(params.id, 'nextcloud', files.adapters)
  const state = report.subsystems.find((s) => s.subsystem === 'nextcloud')?.status === 'ok' ? 'created' : 'later'
  await recordNewAudit({ userId: user.id, field: 'org_unit.folder.create', oldValue: null, newValue: `${params.id}:${state}` })
  if (state === 'later') {
    return json(withWarnings({ success: false, state, error: m['members.admin.committee.folder.later']() }), { status: 207 })
  }
  return json(withWarnings({ success: true, state }))
}
