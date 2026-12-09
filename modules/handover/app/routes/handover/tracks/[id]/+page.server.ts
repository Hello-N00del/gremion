import type { PageServerLoad } from './$types'
import { error } from '@sveltejs/kit'
import { visibleUnitIds } from '$lib/server/handover/access'
import { loadTrackSnapshots } from '$lib/server/handover/event-screens'
import { screenLoad, toSectionCards, toTrackCards } from '$lib/server/handover/track-screens'
import { canEditPlaybook, getTrack, listSections } from '$lib/server/handover/tracks-service'

// One track with its playbook. A track the person cannot see answers 404, the same as an id that does not exist:
// never 403, never data. `canEdit` is the service's rule (an admin, or a member of a bound unit; never on an
// archived track): a signatory sees the track but gets no editor.
export const load: PageServerLoad = ({ locals, params }) =>
  screenLoad(locals, async (user) => {
    const track = await getTrack(user, params.id)
    if (!track) throw error(404, 'not_found')
    const sections = await listSections(user, params.id)
    if (!sections) throw error(404, 'not_found')
    const [[card], scope, canEdit, snapshots] = await Promise.all([toTrackCards([track]), visibleUnitIds(user), canEditPlaybook(user, track), loadTrackSnapshots(user, params.id)])
    return { track: card!, sections: toSectionCards(sections), snapshots, canEdit, admin: scope.admin }
  })
