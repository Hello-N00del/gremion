// Who may ask for the preview of minutes that wait for publishing: a person who may approve them,
// and an admin (who may not approve minutes they submitted or created themselves, but writes them).
import { error } from '@sveltejs/kit'
import type { RequestEvent } from '@sveltejs/kit'
import { hasRole, Role } from '$lib/auth'
import type { SessionUser } from '$lib/auth'
import { evaluateApprover, APPROVAL_MESSAGES } from '$lib/governance/protocol-approval'
import { getProtocol, isVotingMemberOfBody, type Protocol } from './protocol-db'
import { requireUuidParams } from './route-ids'
import { m } from '$lib/i18n/paraglide/messages.js'

/** The submitted minutes the event names, or the refusal. Published minutes have no preview. */
export async function requirePreviewableProtocol(event: RequestEvent): Promise<Protocol> {
  const user = event.locals.user as SessionUser | undefined
  if (!user) throw error(401, 'Unauthenticated')
  requireUuidParams(event, 'id')
  const isAdmin = hasRole(user.roles, Role.CouncilAdmin)

  const protocol = await getProtocol(event.params.id!)
  // Someone who may not approve at all gets the same answer whether or not the protocol exists.
  if (!protocol) throw error(isAdmin ? 404 : 403, isAdmin ? m['api.minutesNotFound']() : APPROVAL_MESSAGES['not-eligible'])
  if (!isAdmin) {
    const verdict = evaluateApprover(protocol, {
      userId: user.id,
      isAdmin,
      isVotingMember: await isVotingMemberOfBody(protocol.committee_id, user.id),
    })
    if (!verdict.ok) throw error(403, verdict.message)
  }
  if (protocol.status !== 'submitted') throw error(400, m['api.onlySubmittedMinutesCan']())
  return protocol
}
