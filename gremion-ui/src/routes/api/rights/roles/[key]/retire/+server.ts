import type { RequestHandler } from './$types'
import { retireRoleFlow } from '$lib/server/members-admin/roles'
import { answering, enter } from '$lib/server/members-admin/flow'
import { requireRecentSignIn } from '$lib/server/auth/recent-sign-in'

// User management (U17): POST /api/rights/roles/[key]/retire. The effect is immediate (the rights decision reads the role row); the history is kept.
export const POST: RequestHandler = async (event) => {
  const e = await enter(event)
  if (e instanceof Response) return e
  return answering(() => retireRoleFlow('gremion-ui/src/routes/api/rights/roles/[key]/retire/+server.ts#POST:POST:1', e, event, event.params.key, () => requireRecentSignIn(event.locals)))
}
