import type { RequestHandler } from './$types'
import { answering, enter, objectBody } from '$lib/server/members-admin/flow'
import { setVotingFlow } from '$lib/server/members-admin/voting'

// User management (U17): PATCH /api/rights/memberships/[id]/voting `{ voting, basis? }`. The id is a membership id of the kernel model. Where the model asks for a
// basis (an election, a decision, a paper decision) the kernel answers basis_required; the `changeId` it returns goes into the audit entry.
export const PATCH: RequestHandler = async (event) => {
  const e = await enter(event)
  if (e instanceof Response) return e
  const body = await objectBody(event.request)
  if (body instanceof Response) return body
  return answering(() => setVotingFlow('gremion-ui/src/routes/api/rights/memberships/[id]/voting/+server.ts#PATCH:PATCH:1', e, event, event.params.id, body))
}
