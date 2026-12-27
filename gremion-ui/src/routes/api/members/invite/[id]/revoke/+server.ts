import type { RequestHandler } from './$types'
import { answering, enter } from '$lib/server/members-admin/flow'
import { success } from '$lib/server/members-admin/errors'
import { revokeInvite } from '$lib/server/members-admin/invite'
import { inviteErrorResponse } from '$lib/server/members-admin/invite-errors'
import { requireInviteRateLimit } from '$lib/server/rate-limit'
import { requireRecentSignIn } from '$lib/server/auth/recent-sign-in'

// User management (U20a): POST /api/members/invite/<invitation id>/revoke ends what the invitation placed, at once, and switches the
// account off only when it has no credential and holds nothing else.
const SITE = 'gremion-ui/src/routes/api/members/invite/[id]/revoke/+server.ts#POST:POST:1'

export const POST: RequestHandler = async (event) => {
  const e = await enter(event)
  if (e instanceof Response) return e
  const limited = requireInviteRateLimit(e.actor)
  if (limited) return limited
  return answering(async () => {
    try {
      const { warnings, ...data } = await revokeInvite(e.user, event.params.id, SITE, () => requireRecentSignIn(event.locals))
      return success(data, warnings)
    } catch (err) {
      const answer = inviteErrorResponse(err)
      if (answer === null) throw err
      return answer
    }
  })
}
