import type { RequestHandler } from './$types'
import { createRoleFlow, listRoles } from '$lib/server/members-admin/roles'
import { answering, enter, objectBody } from '$lib/server/members-admin/flow'

// User management (U17): GET /api/rights/roles[?unitId=] lists the roles a committee can use (or, customer-wide, the whole catalogue);
// POST creates a role `{ unitId?, labelDe, labelEn, capabilityKeys }` (no unitId = a customer-wide role). Order: signed in, roster.source
// (409 roster_not_cut_over while `app`), the right for the committee the request names, validation, the kernel, the audit entry.
const SITE = (m: string) => `gremion-ui/src/routes/api/rights/roles/+server.ts#${m}:${m}:1`

export const GET: RequestHandler = async (event) => {
  const e = await enter(event)
  if (e instanceof Response) return e
  const unitId = event.url.searchParams.get('unitId')
  return answering(() => listRoles(SITE('GET'), e, event, unitId))
}

export const POST: RequestHandler = async (event) => {
  const e = await enter(event)
  if (e instanceof Response) return e
  const body = await objectBody(event.request)
  if (body instanceof Response) return body
  return answering(() => createRoleFlow(SITE('POST'), e, event, body))
}
