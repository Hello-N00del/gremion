import { error, json } from '@sveltejs/kit'
import type { RequestEvent } from '@sveltejs/kit'
import { hasRole, Role } from '$lib/auth'
import type { SessionUser } from '$lib/auth'
import { getProtocol } from '$lib/server/protocols/protocol-db'
import { requireUuidParams } from '$lib/server/protocols/route-ids'
import { getTenantProtocolDocumentPort } from '$lib/server/protocols/document-port'
import { getOrgUnit, isMemberOf } from '$lib/server/governance/org-units-db'
import { seesAllGovernance, viewerCanSeeProtocol } from '$lib/server/governance/visibility'
import { m } from '$lib/i18n/paraglide/messages.js'

function requireAuth(event: RequestEvent): SessionUser {
  const user = event.locals.user as SessionUser | undefined
  if (!user) throw error(401, 'Unauthenticated')
  return user
}

export async function GET(event: RequestEvent) {
  const user = requireAuth(event)
  requireUuidParams(event, 'id')
  const protocol = await getProtocol(event.params.id!)
  if (!protocol) throw error(404, m['api.minutesNotFound']())
  // Who may not read these minutes is told there are none, before anything about their state
  // (governance/visibility.ts), with the same answer as for a missing one.
  if (!seesAllGovernance(user)) {
    const unit = await getOrgUnit(protocol.committee_id)
    if (!unit || !(await viewerCanSeeProtocol(user, protocol.committee_id, unit, protocol.status))) {
      throw error(404, m['api.minutesNotFound']())
    }
  }
  if (protocol.status !== 'draft') throw error(403, m['api.onlyDraftsCanBe2']())

  const isGuest = user.roles.length === 1 && user.roles[0] === Role.Guest
  if (isGuest && !protocol.guest_edit_enabled) throw error(403, m['api.guestAccessNotEnabled']())
  if (!hasRole(user.roles, Role.Member) && !protocol.guest_edit_enabled) throw error(403, m['api.accessDenied']())
  // R29-F104-KTWIN (kernel twin of F1-FIX-04, S3#28): an edit token is a WRITE
  // on a committee's minutes. Only a member of the protocol's unit (a Guest one
  // included, when guest editing is on) or a CouncilAdmin may mint it --
  // whatever the unit's visibility, so a Member of committee A can no longer
  // rewrite B's draft.
  if (!seesAllGovernance(user) && !(await isMemberOf(protocol.committee_id, user.id))) {
    throw error(403, m['api.onlyMembersCommitteeCan']())
  }

  if (!protocol.nextcloud_draft_path) throw error(400, m['api.noDraftDocumentAvailable']())
  // A3a-2: the WOPI editor URL is minted by the files module's document port.
  const docs = await getTenantProtocolDocumentPort(event.locals)
  if (!docs) throw error(503, m['api.documentServiceNotAvailable']())
  // The origin the browser has for this app: the editor posts its messages (save, close) to it.
  const tokenInfo = await docs.getDraftWopiToken(protocol.nextcloud_draft_path, {
    publicOrigin: event.url.origin,
  })
  return json(tokenInfo)
}
