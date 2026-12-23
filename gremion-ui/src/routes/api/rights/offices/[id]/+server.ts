import type { RequestHandler } from './$types'
import { answering, enter, objectBody } from '$lib/server/members-admin/flow'
import { updateOfficeFlow } from '$lib/server/members-admin/offices'

// User management (U17): PATCH /api/rights/offices/[id] `{ title?, graceDays?, capabilityKeys? }`. The id (the legacy office id or the seat id) is resolved to its
// committee on the server. Raising the grace period of an occupied office with a privileged bundle, or changing a bundle, may ask for the fresh login (401).
export const PATCH: RequestHandler = async (event) => {
  const e = await enter(event)
  if (e instanceof Response) return e
  const body = await objectBody(event.request)
  if (body instanceof Response) return body
  return answering(() => updateOfficeFlow('gremion-ui/src/routes/api/rights/offices/[id]/+server.ts#PATCH:PATCH:1', e, event, event.params.id, body))
}
