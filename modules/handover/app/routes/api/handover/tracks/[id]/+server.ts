import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { getTrack, updateTrack } from '$lib/server/handover/tracks-service'
import { readJsonBody, tracksRoute } from '$lib/server/handover/tracks-route'

// GET /api/handover/tracks/[id]: one track with its bindings and modules. A track the person cannot see answers
// 404 not_found, the same as an id that does not exist: never 403, never data.
export const GET: RequestHandler = ({ locals, params }) =>
  tracksRoute(locals, async (user) => {
    const track = await getTrack(user, params.id)
    return track ? json({ data: track }) : json({ error: 'not_found' }, { status: 404 })
  })

// PATCH /api/handover/tracks/[id]: name, description, countersignature, proposal window. Install admin only.
export const PATCH: RequestHandler = ({ locals, params, request }) =>
  tracksRoute(locals, async (user) => json({ data: await updateTrack(user, params.id, await readJsonBody(request)) }))
