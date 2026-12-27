import type { RequestHandler } from './$types'
import { answering, enter } from '$lib/server/members-admin/flow'
import { revokeFlow } from '$lib/server/members-admin/grants'
import { requireRecentSignIn } from '$lib/server/auth/recent-sign-in'

// User management (U17): POST /api/rights/grants/[id]/revoke. The grant is resolved to its committee on the server. A grant that follows a membership or an
// office is not taken back here (the kernel answers derived_grant): end the membership or the office.
export const POST: RequestHandler = async (event) => {
  const e = await enter(event)
  if (e instanceof Response) return e
  return answering(() => revokeFlow('gremion-ui/src/routes/api/rights/grants/[id]/revoke/+server.ts#POST:POST:1', e, event, event.params.id, { confirm: () => requireRecentSignIn(event.locals) }))
}
