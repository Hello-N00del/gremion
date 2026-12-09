import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { signEventService } from '$lib/server/handover/events-service'
import { readJsonBody, signingRoute } from '$lib/server/handover/tracks-route'

// POST /api/handover/events/[id]/sign { signatoryId, capacity }: the designated signatory signs, themself, with a
// FRESH step-up. Without one the answer is 401 { error: 'STEP_UP_REQUIRED', requiredLoa: 2 }. The last signature of
// the signing floor finishes the event (freeze, audit entry, finalize); the answer is the event.
export const POST: RequestHandler = ({ locals, params, request }) =>
  signingRoute(locals, async (session) => json({ data: await signEventService(session, params.id, await readJsonBody(request)) }))
