import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { completeEventStep } from '$lib/server/handover/events-service'
import { readJsonBody, tracksRoute } from '$lib/server/handover/tracks-route'

// POST /api/handover/events/[id]/steps { stepKey }: a module step of the event is done ('<module>:<step>', a key the
// event has). The outgoing person of the event or an admin.
export const POST: RequestHandler = ({ locals, params, request }) =>
  tracksRoute(locals, async (user) => json({ data: await completeEventStep(user, params.id, await readJsonBody(request)) }))
