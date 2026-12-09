import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { finishEventService } from '$lib/server/handover/events-service'
import { tracksRoute } from '$lib/server/handover/tracks-route'

// POST /api/handover/events/[id]/finish: repeats the last step of a signature (freeze, audit entry, finalize), safe
// at any point: after a crash, a failed audit write (502 audit_pending) or a signature that could not finish. An
// admin, the outgoing person or a signatory of the event.
export const POST: RequestHandler = ({ locals, params }) => tracksRoute(locals, async (user) => json({ data: await finishEventService(user, params.id) }))
