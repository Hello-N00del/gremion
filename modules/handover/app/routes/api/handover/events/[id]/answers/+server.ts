import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { answerQuestion } from '$lib/server/handover/events-service'
import { readJsonBody, tracksRoute } from '$lib/server/handover/tracks-route'

// POST /api/handover/events/[id]/answers { questionId, answer }: the outgoing person answers a question of THIS
// event (a question id of another event is 404 not_found). Not the incoming person.
export const POST: RequestHandler = ({ locals, params, request }) =>
  tracksRoute(locals, async (user) => json({ data: await answerQuestion(user, params.id, await readJsonBody(request)) }))
