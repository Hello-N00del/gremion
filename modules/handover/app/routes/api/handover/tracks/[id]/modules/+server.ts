import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { setModules } from '$lib/server/handover/tracks-service'
import { readJsonBody, tracksRoute } from '$lib/server/handover/tracks-route'

// PUT /api/handover/tracks/[id]/modules: replaces which modules contribute to a handover of the track
// ({ modules: ['board', ...] }). Install admin only; a module that is off simply contributes nothing.
export const PUT: RequestHandler = ({ locals, params, request }) =>
  tracksRoute(locals, async (user) => json({ data: await setModules(user, params.id, await readJsonBody(request)) }))
