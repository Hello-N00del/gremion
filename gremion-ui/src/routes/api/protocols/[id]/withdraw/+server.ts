import { error, json } from '@sveltejs/kit'
import type { RequestEvent } from '@sveltejs/kit'
import { hasRole, Role } from '$lib/auth'
import type { SessionUser } from '$lib/auth'
import { getProtocol, withdrawSubmission, type Protocol } from '$lib/server/protocols/protocol-db'
import { getOrgUnit } from '$lib/server/governance/org-units-db'
import { viewerCanSeeProtocol } from '$lib/server/governance/visibility'
import { requireUuidParams } from '$lib/server/protocols/route-ids'
import { canWithdrawSubmission, LIFECYCLE_MESSAGES } from '$lib/governance/protocol-lifecycle'
import { m } from '$lib/i18n/paraglide/messages.js'

function requireAuth(event: RequestEvent): SessionUser {
  const user = event.locals.user as SessionUser | undefined
  if (!user) throw error(401, 'Unauthenticated')
  return user
}

/** Whether the answer may carry the record. Asked after the write, so a failed look-up says no and is logged. */
async function mayRead(user: SessionUser, protocol: Protocol): Promise<boolean> {
  try {
    const unit = await getOrgUnit(protocol.committee_id)
    return !!unit && (await viewerCanSeeProtocol(user, protocol.committee_id, unit, protocol.status))
  } catch (e) {
    console.error('[api/protocols/withdraw] the roster could not be read, answering with the state alone:', e instanceof Error ? e.name : 'error')
    return false
  }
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
    throw error(isAdmin ? 404 : 403, isAdmin ? m['api.minutesNotFound']() : LIFECYCLE_MESSAGES.withdrawNotAllowed)
  }
  const verdict = canWithdrawSubmission(protocol, { userId: user.id, isAdmin })
  if (!verdict.ok) throw error(verdict.reason === 'wrong-state' ? 400 : 403, verdict.message)

  // One guarded statement: it matches only while the row is still submitted, so a publish
  // that committed first wins and the withdraw is refused instead of reverting a publication.
  const updated = await withdrawSubmission(protocol.id, user.id)
  if (!updated) {
    throw error(409, m['api.minutesNoLongerSubmitted']())
  }
  // Taking a submission back is not reading it: a submitter who has since left the roster (and is no
  // governance admin) is told the new state and nothing of the record.
  const reads = await mayRead(user, updated)
  return json({ protocol: reads ? updated : { id: updated.id, status: updated.status } })
}
