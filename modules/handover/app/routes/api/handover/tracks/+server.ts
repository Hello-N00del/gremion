import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { createTrack, listVisibleTracks } from '$lib/server/handover/tracks-service'
import { readJsonBody, tracksRoute } from '$lib/server/handover/tracks-route'

// GET /api/handover/tracks: the tracks the person may see (the leaf applies the visibility rule).
export const GET: RequestHandler = ({ locals }) => tracksRoute(locals, async (user) => json({ data: await listVisibleTracks(user) }))

// POST /api/handover/tracks: the install admin creates a track, optionally with its bindings (roles are
// resolved to their org unit here) and its contribution modules, in one step. 403 for anyone else, 422 for a
// payload without a name or with a secret-looking text.
export const POST: RequestHandler = ({ locals, request }) =>
  tracksRoute(locals, async (user) => json({ data: await createTrack(user, await readJsonBody(request)) }, { status: 201 }))
