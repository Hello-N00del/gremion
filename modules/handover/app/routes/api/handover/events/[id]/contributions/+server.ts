import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { refreshEventContributions } from '$lib/server/handover/events-service'
import { tracksRoute } from '$lib/server/handover/tracks-route'

// POST /api/handover/events/[id]/contributions: ask every module the track selects again and store the answers.
// The outgoing person of the event or an admin. The body is NOT read: the org units are the ones of the track's
// stored bindings, never the caller's. A module that fails or is off is stored as unavailable or inactive; the
// answer is still 200.
export const POST: RequestHandler = ({ locals, params }) =>
  tracksRoute(locals, async (user) => json({ data: await refreshEventContributions(user, params.id) }))
