import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { readSnapshot } from '$lib/server/handover/events-service'
import { tracksRoute } from '$lib/server/handover/tracks-route'

// GET /api/handover/snapshots/[id]: the sealed snapshot with its document and the result of its verification. The
// snapshot of an event the person cannot see answers 404 not_found, the same as an id that does not exist.
export const GET: RequestHandler = ({ locals, params }) => tracksRoute(locals, async (user) => json({ data: await readSnapshot(user, params.id) }))
