import type { PageServerLoad } from './$types'
import { visibleUnitIds } from '$lib/server/handover/access'
import { screenLoad, toTrackCards } from '$lib/server/handover/track-screens'
import { listVisibleTracks } from '$lib/server/handover/tracks-service'

// The track list: the tracks the person may see (the leaf applies the visibility rule: members of a bound unit,
// the signatories of its events, the install admin) and whether to offer the admin page. 403 for anyone who is
// not a signed-in member; a leaf that is down is a 503 page, not a 500. The module gate (config.modules.handover)
// is applied before this load runs, by the page-access hook.
export const load: PageServerLoad = ({ locals }) =>
  screenLoad(locals, async (user) => {
    const [tracks, scope] = await Promise.all([listVisibleTracks(user), visibleUnitIds(user)])
    return { tracks: await toTrackCards(tracks), admin: scope.admin }
  })
