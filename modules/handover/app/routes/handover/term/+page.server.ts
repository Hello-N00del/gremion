import type { PageServerLoad } from './$types'
import { loadTermScreen } from '$lib/server/handover/event-screens'
import { screenLoad } from '$lib/server/handover/track-screens'

// The end-of-term overview: /handover/term?from=YYYY-MM-DD&to=YYYY-MM-DD. A view over the handovers the person may see;
// nothing here changes anything. A period that is no calendar day (or runs backwards) is shown without a filter and says so.
export const load: PageServerLoad = ({ locals, url }) =>
  screenLoad(locals, (user) => loadTermScreen(user, { from: url.searchParams.get('from'), to: url.searchParams.get('to') }))
