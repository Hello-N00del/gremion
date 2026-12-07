import { error, json } from '@sveltejs/kit'
import type { RequestEvent } from '@sveltejs/kit'
import { hasRole, Role } from '$lib/auth'
import type { SessionUser } from '$lib/auth'
import { getProtocol, setProtocolStatus, listResolutions } from '$lib/server/protocols/protocol-db'
import { untalliedResolutionsMessage } from '$lib/governance/resolution-vote-state'
import { firstMisfittingResolution } from '$lib/governance/resolution-plausibility'
import { getQuorumContext } from '$lib/server/governance/quorum'
import { requireUuidParams } from '$lib/server/protocols/route-ids'
import { m } from '$lib/i18n/paraglide/messages.js'

function requireAuth(event: RequestEvent): SessionUser {
  const user = event.locals.user as SessionUser | undefined
  if (!user) throw error(401, 'Unauthenticated')
  return user
}

export async function POST(event: RequestEvent) {
  try {
    const user = requireAuth(event)
    if (!hasRole(user.roles, Role.CouncilAdmin)) throw error(403, m['api.onlyAdminsCanSubmit']())
    requireUuidParams(event, 'id')

    const protocol = await getProtocol(event.params.id!)
    if (!protocol) throw error(404, m['api.minutesNotFound']())
    if (protocol.status !== 'draft') throw error(400, m['api.onlyDraftsCanBe']())

    // Every counted resolution needs its vote BEFORE the protocol leaves draft:
    // the page edits resolutions in draft only, and publish (= adoption) refuses a
    // resolution nobody voted on. A fresh row is 0/0/0 with the rule engine's
    // placeholder "rejected"; submitting it would freeze a decision that was never
    // taken. The admin enters the count, withdraws the resolution or deletes it.
    const resolutions = await listResolutions(protocol.id)
    const untallied = untalliedResolutionsMessage(resolutions)
    if (untallied) throw error(422, untallied)

    // Every decision has to fit the meeting before the protocol leaves draft: once it is
    // submitted the attendance is frozen and a counted resolution is not editable, so a
    // count above the members present, or a decision of a meeting that is not
    // beschlussfähig, would leave publish refused with the attendance out of reach. The
    // same rule as the resolution routes and the publish gate; a withdrawn resolution is
    // exempt (it is the way out).
    if (resolutions.some((r) => r.result !== 'withdrawn')) {
      const misfit = firstMisfittingResolution(resolutions, await getQuorumContext(protocol.id))
      if (misfit) {
        throw error(
          422,
          m['api.resolution']({ sequence_nr: misfit.resolution.sequence_nr, message: misfit.refusal.message }) +
            ' ' +
            m['api.beforeSubmittingCorrectAttendance'](),
        )
      }
    }

    // (open-core carve) Submission previously created a Nextcloud Polls approval
    // vote and stored its id on the protocol. Nextcloud Polls is a feature
    // module, not part of the governance kernel; approval is gated natively at
    // publish via the INV-5 quorum context. Beyond the vote check above, submit
    // flips the status.
    // The submitter is recorded: a second person has to approve (see publish).
    const updated = await setProtocolStatus(protocol.id, 'submitted', { actorId: user.id })
    return json({ protocol: updated })
  } catch (e) {
    const err = e as { status?: number; body?: { message?: string } }
    if (err?.status) return json({ error: err.body?.message ?? 'Error' }, { status: err.status })
    throw e
  }
}
