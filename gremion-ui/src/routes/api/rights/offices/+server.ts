import type { RequestHandler } from './$types'
import { answering, enter, objectBody } from '$lib/server/members-admin/flow'
import { createOfficeFlow, listOffices } from '$lib/server/members-admin/offices'

// User management (U17): GET /api/rights/offices?unitId= lists the offices of a committee (with `bundleEmpty`: an office confers nothing until its bundle is
// edited); POST creates one `{ unitId, name, electionMethod?, isElected?, gracePeriodDays?, capabilityKeys? }` through the same port function as the legacy route.
export const GET: RequestHandler = async (event) => {
  const e = await enter(event)
  if (e instanceof Response) return e
  return answering(() => listOffices('gremion-ui/src/routes/api/rights/offices/+server.ts#GET:GET:1', e, event, event.url.searchParams.get('unitId')))
}

export const POST: RequestHandler = async (event) => {
  const e = await enter(event)
  if (e instanceof Response) return e
  const body = await objectBody(event.request)
  if (body instanceof Response) return body
  return answering(() => createOfficeFlow('gremion-ui/src/routes/api/rights/offices/+server.ts#POST:POST:1', e, event, body))
}
