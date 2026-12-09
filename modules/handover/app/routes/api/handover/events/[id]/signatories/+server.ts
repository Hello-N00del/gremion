import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { designateSignatories } from '$lib/server/handover/events-service'
import { readJsonBody, tracksRoute } from '$lib/server/handover/tracks-route'

// PUT /api/handover/events/[id]/signatories { signatories: [{ partyKind, userId, displayName? }] }: who signs, until
// the first signature. Install admin only (dropping a proposed incoming person is the same right).
export const PUT: RequestHandler = ({ locals, params, request }) =>
  tracksRoute(locals, async (user) => json({ data: await designateSignatories(user, params.id, await readJsonBody(request)) }))
