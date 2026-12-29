import { error } from '@sveltejs/kit'
import type { PageServerLoad } from './$types'
import { hasRole, Role } from '$lib/auth'
import type { SessionUser } from '$lib/auth/types'
import { createPollsClient } from '$lib/server/polls/polls-client'
import { pollAccessStatus } from '$lib/server/polls/tenant-scope'
import { m } from '$lib/i18n/paraglide/messages.js'

export const load: PageServerLoad = async ({ params, locals }) => {
  const session = await locals.auth()
  const user = session?.user as SessionUser | undefined
  if (!user || !hasRole(user.roles, Role.Member)) {
    error(403, 'Forbidden')
  }

  const pollId = Number(params.id)
  if (!Number.isInteger(pollId) || pollId < 1) {
    error(400, m['votes.invalidPollId']())
  }

  // Per-user client so vote state (currentUserStatus) is the viewer's, not the
  // shared NC admin's (#411).
  const client = createPollsClient({ oidcBearer: locals.accessToken ?? undefined })
  try {
    const poll = await client.getPollWithOptions(pollId)
    // Top bar: the id segment shows the poll title instead of the bare number, and the
    // section segment reads like the list it came from. A blank title never falls back to the id.
    const title = poll.configuration?.title?.trim() || m['votes.poll']()
    // Closing and deleting are for the people who create polls; the API checks it again on every request.
    const canManage = hasRole(user.roles, Role.CouncilAdmin)
    // That section name is the votes list's, so it leads there and not to /polls.
    return { poll, canManage, crumbOverrides: { polls: m['nav.item.votes'](), [params.id]: title }, crumbLinks: { '/polls': '/votes' } }
  } catch (err) {
    // The Polls client throws `Nextcloud Polls <path> → <status>` on a non-2xx
    // response. Map a not-found poll (deleted, or an id that never existed) to a
    // clean SvelteKit 404; rethrow everything else (auth, 5xx, network) so the
    // error boundary and logs still see the real failure.
    if (pollAccessStatus(err) === 404) error(404, m['api.pollNotFound']())
    if (err instanceof Error && /→\s*404\b/.test(err.message)) {
      error(404, m['api.pollNotFound']())
    }
    throw err
  }
}
