import type { RequestHandler } from './$types'
import { json } from '@sveltejs/kit'
import { can } from '$lib/rights/can'
import { getKeycloakAdminClient } from '$lib/server/keycloak-admin'
import { failure } from '$lib/server/members-admin/errors'
import { deny, enter } from '$lib/server/members-admin/flow'
import { authorise, locateUnit } from '$lib/server/members-admin/scope'
import { infixSearch, searchWords, SEARCH_MAX_WORDS } from '$lib/server/members/search-words'
import { m } from '$lib/i18n/paraglide/messages.js'

// The person search of the add-member panel on the kernel roster (user management):
//
//   GET /members/committees/[id]/candidates?search=<term>&max=<n>
//   -> { success: true, data: [{ id, firstName, lastName, username, email }] }
//
// Who: whoever may add members to THIS committee (idt.membership.manage there, the right that shows the panel and that the add route asks), so a
// committee admin needs no realm role. 409 while the roster is kept in the app: the panel then searches GET /api/users.
// Fields: the address, and a sign-in name that is one, only for someone who also manages people (idt.person.manage); everyone else reads names.
// Search and bounds are those of GET /api/users: any part of a name or an address, the calling tenant's realm only, service and disabled accounts
// left out, `max` 1..25, at most 100 characters and 8 words. No search term and no address is logged.

const MAX_DEFAULT = 10
const MAX_CEILING = 25
const SEARCH_MAX_LENGTH = 100
const SERVICE_ACCOUNT_PREFIX = 'service-account-'

export const GET: RequestHandler = async (event) => {
  const e = await enter(event)
  if (e instanceof Response) return e
  const unit = await locateUnit(event.params.id)
  const denied = await authorise(event, e.user, 'idt.membership.manage', unit.scope, 'gremion-ui/src/routes/members/committees/[id]/candidates/+server.ts#GET:GET:1')
  if (denied !== null) return deny(denied)
  const tenant = event.locals.tenant
  if (!tenant) return failure('forbidden', 403)

  const search = (event.url.searchParams.get('search') ?? '').trim()
  if (search.length > SEARCH_MAX_LENGTH) return json({ success: false, error: m['api.searchTermTooLong']() }, { status: 400 })
  const words = searchWords(search)
  if (words.length === 0) return json({ success: true, data: [] })
  if (words.length > SEARCH_MAX_WORDS) return json({ success: false, error: m['api.tooManySearchTerms']() }, { status: 400 })

  const asked = Number.parseInt(event.url.searchParams.get('max') ?? '', 10)
  const max = Number.isFinite(asked) ? Math.min(MAX_CEILING, Math.max(1, asked)) : MAX_DEFAULT

  try {
    const found = await getKeycloakAdminClient(tenant).listUsers({ search: infixSearch(words), max, first: 0, enabled: true })
    const withAddress = await can(e.user, 'idt.person.manage', 'customer')
    const shown = (value: string): string => (withAddress || !value.includes('@') ? value : '')
    const data = found
      .filter((u) => !u.username.startsWith(SERVICE_ACCOUNT_PREFIX))
      .map((u) => ({ id: u.id, firstName: u.firstName ?? '', lastName: u.lastName ?? '', username: shown(u.username), email: shown(u.email ?? '') }))
    return json({ success: true, data })
  } catch (err) {
    // The upstream text can echo the search term (an address); log the error class only.
    console.error('[committee-candidates] member search failed:', err instanceof Error ? err.name : 'error')
    return json({ success: false, error: m['api.memberSearchFailed']() }, { status: 502 })
  }
}
