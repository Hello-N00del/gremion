import { error, json } from '@sveltejs/kit'
import type { RequestEvent } from '@sveltejs/kit'
import { hasRole, Role } from '$lib/auth'
import type { SessionUser } from '$lib/auth'
import { getProtocol, withdrawSubmission } from '$lib/server/protocols/protocol-db'
import { requireUuidParams } from '$lib/server/protocols/route-ids'
import { canWithdrawSubmission, LIFECYCLE_MESSAGES } from '$lib/governance/protocol-lifecycle'

function requireAuth(event: RequestEvent): SessionUser {
  const user = event.locals.user as SessionUser | undefined
  if (!user) throw error(401, 'Unauthenticated')
  return user
}

// A submitted protocol goes back to a draft: the person who submitted it (or an admin) takes
// it back, for example because nobody else can approve it yet or the text needs another round.
// The submitter and the time are cleared, so the next submission starts the two-person publish
// over; an audit entry keeps who submitted and who withdrew. Who may approve is not touched.
export async function POST(event: RequestEvent) {
  const user = requireAuth(event)
  requireUuidParams(event, 'id')
  const isAdmin = hasRole(user.roles, Role.CouncilAdmin)

  const protocol = await getProtocol(event.params.id!)
  // Someone who may not withdraw at all gets the same answer whether or not the protocol exists.
  if (!protocol) {
    throw error(isAdmin ? 404 : 403, isAdmin ? 'Protokoll nicht gefunden' : LIFECYCLE_MESSAGES.withdrawNotAllowed)
  }
  const verdict = canWithdrawSubmission(protocol, { userId: user.id, isAdmin })
  if (!verdict.ok) throw error(verdict.reason === 'wrong-state' ? 400 : 403, verdict.message)

  // One guarded statement: it matches only while the row is still submitted, so a publish
  // that committed first wins and the withdraw is refused instead of reverting a publication.
  const updated = await withdrawSubmission(protocol.id, user.id)
  if (!updated) {
    throw error(409, 'Das Protokoll ist nicht mehr eingereicht, vermutlich wurde es gerade veröffentlicht. Bitte die Seite neu laden.')
  }
  return json({ protocol: updated })
}
