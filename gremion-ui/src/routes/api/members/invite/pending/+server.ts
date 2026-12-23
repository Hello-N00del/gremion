import type { RequestHandler } from './$types'
import { answering, enter } from '$lib/server/members-admin/flow'
import { success } from '$lib/server/members-admin/errors'
import { listPending } from '$lib/server/members-admin/invite'
import { inviteErrorResponse } from '$lib/server/members-admin/invite-errors'

// User management (U20a): GET /api/members/invite/pending lists the open invitations the caller may manage.
export const GET: RequestHandler = async (event) => {
  const e = await enter(event)
  if (e instanceof Response) return e
  return answering(async () => {
    try {
      return success(await listPending(e.user))
    } catch (err) {
      const answer = inviteErrorResponse(err)
      if (answer === null) throw err
      return answer
    }
  })
}
