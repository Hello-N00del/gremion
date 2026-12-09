import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { addEventGap } from '$lib/server/handover/events-service'
import { readJsonBody, tracksRoute } from '$lib/server/handover/tracks-route'

// POST /api/handover/events/[id]/gaps { sectionId?, stepKey?, code, note? }: documents why something is missing,
// so the completeness gate does not block on it. The outgoing person of the event or an admin.
export const POST: RequestHandler = ({ locals, params, request }) =>
  tracksRoute(locals, async (user) => json({ data: await addEventGap(user, params.id, await readJsonBody(request)) }))
