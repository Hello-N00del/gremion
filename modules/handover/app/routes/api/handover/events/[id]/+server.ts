import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { getEvent } from '$lib/server/handover/events-service'
import { tracksRoute } from '$lib/server/handover/tracks-route'

// GET /api/handover/events/[id]: the event with its signatories, gaps, steps, contributions, questions, the gate and
// the signing floor. An event the person cannot see answers 404 not_found, the same as an id that does not exist:
// never 403, never data.
export const GET: RequestHandler = ({ locals, params }) => tracksRoute(locals, async (user) => json({ data: await getEvent(user, params.id) }))
