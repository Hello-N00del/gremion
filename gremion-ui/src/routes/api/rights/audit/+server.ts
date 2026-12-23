import type { RequestHandler } from './$types'
import { listAudit } from '$lib/server/members-admin/audit-reader'
import { answering, enter } from '$lib/server/members-admin/flow'

// User management (U17): GET /api/rights/audit[?unitId=&limit=&before=] the audit entries of the scopes the caller may see (a customer-wide reader: all; a committee admin: their committees).
export const GET: RequestHandler = async (event) => {
  const e = await enter(event)
  if (e instanceof Response) return e
  const p = event.url.searchParams
  return answering(() => listAudit('gremion-ui/src/routes/api/rights/audit/+server.ts#GET:GET:1', e, event, { unitId: p.get('unitId'), limit: p.get('limit'), before: p.get('before') }))
}
