import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { transitionEvent } from '$lib/server/handover/events-service'
import { readJsonBody, tracksRoute } from '$lib/server/handover/tracks-route'

// POST /api/handover/events/[id]/transition { to }: PREPARING -> READY -> HANDOFF (SIGNED only by the finish).
// The outgoing person of the event or an admin.
export const POST: RequestHandler = ({ locals, params, request }) =>
  tracksRoute(locals, async (user) => json({ data: await transitionEvent(user, params.id, await readJsonBody(request)) }))
