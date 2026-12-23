import type { RequestHandler } from './$types'
import { grantAdminFlow, listAdmins, revokeAdminFlow } from '$lib/server/members-admin/admins'
import { answering, enter, objectBody } from '$lib/server/members-admin/flow'

// User management (U17): GET /api/rights/admins[?unitId=] the administrators the caller may see; POST appoints one `{ handle, level: 'customer', role }` or
// `{ handle, level: 'unit', unitId }`; DELETE takes an admin grant back `{ grantId }`. After every grant and revoke the realm roles of the person are projected.
const SITE = (m: string) => `gremion-ui/src/routes/api/rights/admins/+server.ts#${m}:${m}:1`

export const GET: RequestHandler = async (event) => {
  const e = await enter(event)
  if (e instanceof Response) return e
  return answering(() => listAdmins(SITE('GET'), e, event, event.url.searchParams.get('unitId')))
}

export const POST: RequestHandler = async (event) => {
  const e = await enter(event)
  if (e instanceof Response) return e
  const body = await objectBody(event.request)
  if (body instanceof Response) return body
  return answering(() => grantAdminFlow(SITE('POST'), e, event, body))
}

export const DELETE: RequestHandler = async (event) => {
  const e = await enter(event)
  if (e instanceof Response) return e
  const body = await objectBody(event.request)
  if (body instanceof Response) return body
  return answering(() => revokeAdminFlow(SITE('DELETE'), e, event, body))
}
