import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { listProposals } from '$lib/server/handover/events-service'
import { tracksRoute } from '$lib/server/handover/tracks-route'

// GET /api/handover/events/proposals: the offices about to change hands (role assignments and unit terms that end
// within the window of a track), computed, nothing stored. Install admin only: creating the event is the admin's.
export const GET: RequestHandler = ({ locals }) => tracksRoute(locals, async (user) => json({ data: await listProposals(user) }))
