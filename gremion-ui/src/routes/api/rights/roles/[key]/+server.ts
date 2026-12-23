import type { RequestHandler } from './$types'
import { updateRoleFlow } from '$lib/server/members-admin/roles'
import { answering, enter, objectBody } from '$lib/server/members-admin/flow'

// User management (U17): PATCH /api/rights/roles/[key] `{ labelDe?, labelEn?, capabilityKeys? }`. The role is resolved to its committee on the server.
export const PATCH: RequestHandler = async (event) => {
  const e = await enter(event)
  if (e instanceof Response) return e
  const body = await objectBody(event.request)
  if (body instanceof Response) return body
  return answering(() => updateRoleFlow('gremion-ui/src/routes/api/rights/roles/[key]/+server.ts#PATCH:PATCH:1', e, event, event.params.key, body))
}
