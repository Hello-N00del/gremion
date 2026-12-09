import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { createEvent, listEvents } from '$lib/server/handover/events-service'
import { readJsonBody, tracksRoute } from '$lib/server/handover/tracks-route'

// GET /api/handover/events?trackId&state&termFrom&termTo: the events of the tracks the person sees, plus those
// they are a party of (an admin sees all). Newest first, at most 500 per source.
export const GET: RequestHandler = ({ locals, url }) =>
  tracksRoute(locals, async (user) => {
    const query = Object.fromEntries(url.searchParams.entries())
    return json({ data: await listEvents(user, query) })
  })

// POST /api/handover/events: create an event, from a proposal or by hand. Install admin only. The names of the
// people are read from the identity provider unless the body sends them.
export const POST: RequestHandler = ({ locals, request }) =>
  tracksRoute(locals, async (user) => json({ data: await createEvent(user, await readJsonBody(request)) }, { status: 201 }))
