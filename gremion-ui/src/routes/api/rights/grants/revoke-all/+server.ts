import type { RequestHandler } from './$types'
import { answering, enter, objectBody } from '$lib/server/members-admin/flow'
import { revokeAllFlow } from '$lib/server/members-admin/grants'

// User management (U17): POST /api/rights/grants/revoke-all `{ handle }` takes back every open grant of a person that does not follow the roster (always asks
// for the fresh login). The kernel judges each grant; the derived ones that stay are counted in the answer.
export const POST: RequestHandler = async (event) => {
  const e = await enter(event)
  if (e instanceof Response) return e
  const body = await objectBody(event.request)
  if (body instanceof Response) return body
  return answering(() => revokeAllFlow(e, body))
}
