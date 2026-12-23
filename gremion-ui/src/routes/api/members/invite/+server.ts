import type { RequestHandler } from './$types'
import { answering, enter, objectBody } from '$lib/server/members-admin/flow'
import { success } from '$lib/server/members-admin/errors'
import { inviteMember } from '$lib/server/members-admin/invite'
import { inviteErrorResponse } from '$lib/server/members-admin/invite-errors'
import { requireInviteRateLimit } from '$lib/server/rate-limit'

// User management (U20a): POST /api/members/invite
// `{ firstName, lastName, email, language, unitId?, standing?, basis?, seatId?, roleKeys?, admin? }`
// Order: signed in, roster.source (409 roster_not_cut_over while `app`), the rate limit, the right for the committee, every other refusal
// that can be known beforehand, then the account, the placement and the mail (lib/server/members-admin/invite.ts). 201 = a new invitation.
const SITE = 'gremion-ui/src/routes/api/members/invite/+server.ts#POST:POST:1'

export const POST: RequestHandler = async (event) => {
  const e = await enter(event)
  if (e instanceof Response) return e
  const limited = requireInviteRateLimit(e.actor)
  if (limited) return limited
  const body = await objectBody(event.request)
  if (body instanceof Response) return body
  return answering(async () => {
    try {
      const { warnings, ...data } = await inviteMember({ ...e.user, email: event.locals.user?.email }, body, SITE)
      return success(data, warnings, data.result === 'created' ? 201 : 200)
    } catch (err) {
      const answer = inviteErrorResponse(err)
      if (answer === null) throw err
      return answer
    }
  })
}
