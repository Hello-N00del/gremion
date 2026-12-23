import type { RequestHandler } from './$types'
import { answering, enter, objectBody } from '$lib/server/members-admin/flow'
import { issueFlow, listGrants } from '$lib/server/members-admin/grants'

// User management (U17): GET /api/rights/grants[?unitId=&handle=] the live grants of a committee (none: the customer-wide ones); POST gives a person a role or a
// right `{ handle, unitId?, kind: 'role' | 'capability', key, validFrom?, validUntil? }`. A person is named by the handle of the members API.
export const GET: RequestHandler = async (event) => {
  const e = await enter(event)
  if (e instanceof Response) return e
  return answering(() => listGrants('gremion-ui/src/routes/api/rights/grants/+server.ts#GET:GET:1', e, event, { unitId: event.url.searchParams.get('unitId'), handle: event.url.searchParams.get('handle') }))
}

export const POST: RequestHandler = async (event) => {
  const e = await enter(event)
  if (e instanceof Response) return e
  const body = await objectBody(event.request)
  if (body instanceof Response) return body
  return answering(() => issueFlow('gremion-ui/src/routes/api/rights/grants/+server.ts#POST:POST:1', e, event, body))
}
