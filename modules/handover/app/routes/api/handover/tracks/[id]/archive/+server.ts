import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { archiveTrack } from '$lib/server/handover/tracks-service'
import { tracksRoute } from '$lib/server/handover/tracks-route'

// POST /api/handover/tracks/[id]/archive: the install admin archives a track. One way: an archived track is
// read-only and does not come back (409 track_archived on every later write). 403 for anyone else whatever
// the id, 404 for an id that names no track.
export const POST: RequestHandler = ({ locals, params }) => tracksRoute(locals, async (user) => json({ data: await archiveTrack(user, params.id) }))
