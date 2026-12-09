import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { askQuestion } from '$lib/server/handover/events-service'
import { readJsonBody, tracksRoute } from '$lib/server/handover/tracks-route'

// POST /api/handover/events/[id]/questions { question }: the successor asks. The incoming person (signatory
// `incoming`) of the event only: not the outgoing person, not an admin who is neither.
export const POST: RequestHandler = ({ locals, params, request }) =>
  tracksRoute(locals, async (user) => json({ data: await askQuestion(user, params.id, await readJsonBody(request)) }, { status: 201 }))
