import type { RequestHandler } from './$types'
import { answering, enter } from '$lib/server/members-admin/flow'
import { success } from '$lib/server/members-admin/errors'
import { resendInvite } from '$lib/server/members-admin/invite'
import { inviteErrorResponse } from '$lib/server/members-admin/invite-errors'
import { requireInviteRateLimit } from '$lib/server/rate-limit'

// User management (U20a): POST /api/members/invite/<invitation id>/resend sends an open invitation again, with a new expiry.
// 429 resend_limit after the last allowed one.
const SITE = 'gremion-ui/src/routes/api/members/invite/[id]/resend/+server.ts#POST:POST:1'

export const POST: RequestHandler = async (event) => {
  const e = await enter(event)
  if (e instanceof Response) return e
  const limited = requireInviteRateLimit(e.actor)
  if (limited) return limited
  return answering(async () => {
    try {
      const { warnings, ...data } = await resendInvite(e.user, event.params.id, SITE)
      return success(data, warnings)
    } catch (err) {
      const answer = inviteErrorResponse(err)
      if (answer === null) throw err
      return answer
    }
  })
}
