import type { PageServerLoad } from './$types'
import { loadSnapshotScreen } from '$lib/server/handover/event-screens'
import { screenLoad } from '$lib/server/handover/track-screens'

// A sealed handover, for reading. A snapshot of an event the person cannot see answers 404, the same as an id that does
// not exist (the service decides). Nothing on this page changes anything.
export const load: PageServerLoad = ({ locals, params }) => screenLoad(locals, (user) => loadSnapshotScreen(user, params.id))
