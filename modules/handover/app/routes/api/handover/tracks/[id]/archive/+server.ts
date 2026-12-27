import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { handoverAccess } from '$lib/server/handover/access'
import { archiveTrack } from '$lib/server/handover/tracks-service'
import { tracksRoute } from '$lib/server/handover/tracks-route'
import { requireRecentSignIn } from '$lib/server/auth/recent-sign-in'

// POST /api/handover/tracks/[id]/archive: the install admin archives a track. One way: an archived track is
// read-only and does not come back (409 track_archived on every later write). 403 for anyone else whatever
// the id, 404 for an id that names no track.
// Archiving is one way, so an admin has to have signed in just now. Everybody else gets the service's refusal.
export const POST: RequestHandler = ({ locals, params }) =>
  tracksRoute(locals, async (user) => {
    if ((await handoverAccess.visibleUnitIds(user)).admin) {
      const again = requireRecentSignIn(locals)
      if (again) return again
    }
    return json({ data: await archiveTrack(user, params.id) })
  })
