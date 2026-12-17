import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { Role, type SessionUser } from '$lib/auth/types'
import { checkRight } from '$lib/rights/check'

// POST — intentionally returns 501 Not Implemented
// A full data wipe must be initiated from the server CLI for safety.
// This endpoint exists as a stub that documents the required safety gate.
export const POST: RequestHandler = async (event) => {
  const { locals } = event
  const session = await locals.auth()
  const user = session?.user as SessionUser | undefined
  if (!user || !(await checkRight(event, user, { right: 'idt.settings.manage', scope: 'customer', legacy: Role.ITAdmin, site: 'gremion-ui/src/routes/api/settings/wipe/+server.ts#POST:POST:1', module: 'kernel' }))) {
    return json({ success: false, error: 'Forbidden' }, { status: 403 })
  }

  return json(
    {
      success: false,
      error: 'Wipe must be initiated from the server CLI for safety',
    },
    { status: 501 },
  )
}
