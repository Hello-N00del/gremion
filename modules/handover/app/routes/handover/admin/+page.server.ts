import type { PageServerLoad } from './$types'
import { error } from '@sveltejs/kit'
import { visibleUnitIds } from '$lib/server/handover/access'
import { pickerOptions, screenLoad, toTrackCards } from '$lib/server/handover/track-screens'
import { listVisibleTracks } from '$lib/server/handover/tracks-service'
import { CONTRIBUTION_MODULES } from '$lib/handover/track-card'

// The admin page: create, bind, archive tracks, the countersignature switch, the contribution selection. The
// install admin only (decided by the access port, the same fact the routes use); everyone else is 403 and
// nothing is read. Archived tracks are listed (last) so they can be seen, not changed.
export const load: PageServerLoad = ({ locals }) =>
  screenLoad(locals, async (user) => {
    const scope = await visibleUnitIds(user)
    if (!scope.admin) throw error(403, 'Forbidden')
    const [tracks, options] = await Promise.all([listVisibleTracks(user), pickerOptions()])
    return { tracks: await toTrackCards(tracks), units: options.units, roles: options.roles, modules: [...CONTRIBUTION_MODULES] }
  })
