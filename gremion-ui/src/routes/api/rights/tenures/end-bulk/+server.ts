import type { RequestHandler } from './$types'
import { answering, enter, objectBody } from '$lib/server/members-admin/flow'
import { endBulkFlow } from '$lib/server/members-admin/terms'
import { requireRecentSignIn } from '$lib/server/auth/recent-sign-in'

// User management (U17): POST /api/rights/tenures/end-bulk `{ tenureIds (1..200), now: true | endedOn, endReason?, basis? }`: ends office tenures, all or nothing.
export const POST: RequestHandler = async (event) => {
  const e = await enter(event)
  if (e instanceof Response) return e
  const body = await objectBody(event.request)
  if (body instanceof Response) return body
  return answering(() => endBulkFlow('gremion-ui/src/routes/api/rights/tenures/end-bulk/+server.ts#POST:POST:1', e, event, body, () => requireRecentSignIn(event.locals)))
}
