import type { RequestHandler } from './$types'
import { assignableFlow } from '$lib/server/members-admin/assignable'
import { answering, enter } from '$lib/server/members-admin/flow'

// User management (U17): GET /api/rights/assignable[?unitId=] the rights a person may be given in a bundle or as a per-person right, for that committee (none:
// customer scope): modules that are on, no statute-bound right, `notYetActive` while the module's rights mode is shadow.
export const GET: RequestHandler = async (event) => {
  const e = await enter(event)
  if (e instanceof Response) return e
  return answering(() => assignableFlow('gremion-ui/src/routes/api/rights/assignable/+server.ts#GET:GET:1', e, event, event.url.searchParams.get('unitId')))
}
