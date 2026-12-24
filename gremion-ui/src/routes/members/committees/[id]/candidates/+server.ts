import type { RequestHandler } from './$types'
import { json } from '@sveltejs/kit'
import { getKeycloakAdminClient } from '$lib/server/keycloak-admin'
import { failure } from '$lib/server/members-admin/errors'
import { deny, enter } from '$lib/server/members-admin/flow'
import { authorise, locateUnit } from '$lib/server/members-admin/scope'
import { infixSearch, searchWords, SEARCH_MAX_WORDS } from '$lib/server/members/search-words'
import { requireSearchRateLimit } from '$lib/server/rate-limit'
import { visibleUnitNames } from '$lib/server/members/member-view'
import { namesakeMarks } from '$lib/server/members/person-mark'
import type { Viewer } from '$lib/server/governance/visibility'
import { m } from '$lib/i18n/paraglide/messages.js'

// The person search of the add-member panel on the kernel roster (user management):
//
//   GET /members/committees/[id]/candidates?search=<term>&max=<n>
//   -> { success: true, data: [{ id, name }] }
//
// Who: whoever may add members to THIS committee (idt.membership.manage there, the right that shows the panel and that the add route asks), so a
// committee admin needs no realm role. 409 while the roster is kept in the app: the panel then searches GET /api/users.
// Fields: the opaque id the add route takes and the display name, for every caller: no sign-in name, no address. A name that holds an address is left out.
// Two results with one name are told apart in the name itself: the committees the caller may see and a short mark (members/person-mark.ts).
// Bounds: at least one word of three characters (further words narrow the search), `max` 1..5, at most 100 characters and 8 words; any part of a name
// or an address is found, in the calling tenant's realm only, service and disabled accounts left out. The budget is the search budget of one person
// (lib/server/rate-limit). No search term and no address is logged.

const MAX_RESULTS = 5
const SEARCH_MIN_LENGTH = 3
const SEARCH_MAX_LENGTH = 100
const SERVICE_ACCOUNT_PREFIX = 'service-account-'
/** The committees named beside a namesake, as many as the command palette names. */
const NAMED_COMMITTEES = 2

/** "Name (Committee, #MARK)" for those who share a name with another result; the others as they are. */
async function tellApart(found: { id: string; name: string }[], viewer: Viewer): Promise<{ id: string; name: string }[]> {
  const marks = namesakeMarks(found.map((f) => ({ subject: f.id, name: f.name })))
  if (marks.size === 0) return found
  // the committees help beside the mark: without them the search still answers
  const committees = await visibleUnitNames(viewer, [...marks.keys()]).catch((err) => {
    console.warn('[committee-candidates] committee names not read:', err instanceof Error ? err.name : 'error')
    return new Map<string, string[]>()
  })
  return found.map((f) => {
    const mark = marks.get(f.id)
    if (mark === undefined) return f
    return { id: f.id, name: `${f.name} (${[...(committees.get(f.id) ?? []).slice(0, NAMED_COMMITTEES), mark].join(', ')})` }
  })
}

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

  if (!words.some((w) => w.length >= SEARCH_MIN_LENGTH)) return json({ success: false, error: m['members.admin.committee.search_min']() }, { status: 400 })

  const asked = Number.parseInt(event.url.searchParams.get('max') ?? '', 10)
  const max = Number.isFinite(asked) ? Math.min(MAX_RESULTS, Math.max(1, asked)) : MAX_RESULTS
  const tooMany = requireSearchRateLimit(tenant.id, e.user.id)
  if (tooMany) return tooMany

  try {
    const found = await getKeycloakAdminClient(tenant).listUsers({ search: infixSearch(words), max, first: 0, enabled: true })
    const data = found
      .filter((u) => !u.username.startsWith(SERVICE_ACCOUNT_PREFIX))
      .map((u) => {
        const name = [u.firstName, u.lastName].filter(Boolean).join(' ')
        return { id: u.id, name: name.includes('@') ? '' : name }
      })
    return json({ success: true, data: await tellApart(data, { id: e.user.id, roles: e.user.roles ?? [] }) })
  } catch (err) {
    // The upstream text can echo the search term (an address); log the error class only.
    console.error('[committee-candidates] member search failed:', err instanceof Error ? err.name : 'error')
    return json({ success: false, error: m['api.memberSearchFailed']() }, { status: 502 })
  }
}
