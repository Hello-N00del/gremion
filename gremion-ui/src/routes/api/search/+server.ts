import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { pageAccessForTenant } from '$lib/auth'
import type { SessionUser } from '$lib/auth/types'
import { readConfig } from '$lib/server/config'
import { requireSearchRateLimit } from '$lib/server/rate-limit'
import { getKeycloakAdminClient } from '$lib/server/keycloak-admin'
import { disabledModuleForPath } from '$lib/server/module-gate'
import {
  MAX_QUERY_LENGTH,
  MIN_QUERY_LENGTH,
  emptyResults,
  normalizeQuery,
  searchForPalette,
} from '$lib/server/search/palette-search'
import { m } from '$lib/i18n/paraglide/messages.js'

// GET /api/search?q=<text>  -> { success: true, data: { minutes, events, units, people } }
// Each kind is a list of { id, label, hint, href }, at most five per kind. A kind that could not answer is
// an empty list AND named in data.degraded (present only then), so an unanswered kind is told from no hits.
// A kind answered without the caller's unit memberships (that lookup failed) is named in data.partial
// (present only then): its hits are right but may be incomplete.
//
// The command palette (Ctrl+K) searches minutes (title, body, date), calendar events (title, date), units
// (name) and people (name) with this one endpoint. What a person finds is what the page each result links
// to would show them: see lib/server/search/palette-search.ts for the rule per kind.
// Scope: the calling tenant only. The database is read through the request's tenant scope and the Keycloak
// client is built from locals.tenant, never from a request parameter. A request with no tenant is refused.
// Bounds: a query under two characters (after trimming) answers empty without asking any backend; one over
// 100 characters is a 400. No query text and no error text is logged.
// Budget: 60 requests a minute per signed-in person (429 after that, in German).

export const GET: RequestHandler = async ({ url, locals }) => {
  const session = await locals.auth()
  const user = session?.user as SessionUser | undefined
  if (!user) return json({ success: false, error: m['api.notSigned']() }, { status: 401 })
  if (!locals.tenant) return json({ success: false, error: 'Forbidden' }, { status: 403 })
  // 60 searches a minute per person (see wiki page Rate-limits <https://github.com/Hello-N00del/gremion/wiki/Rate-limits>); the palette answers a 429 in its own words.
  const tooMany = requireSearchRateLimit(locals.tenant.id, user.id)
  if (tooMany) return tooMany

  const query = normalizeQuery(url.searchParams.get('q'))
  if (query.length > MAX_QUERY_LENGTH) {
    return json({ success: false, error: m['api.searchTermTooLong']() }, { status: 400 })
  }
  if (query.length < MIN_QUERY_LENGTH) return json({ success: true, data: emptyResults() })

  const data = await searchForPalette({
    query,
    user,
    kc: getKeycloakAdminClient(locals.tenant),
    pageAccess: pageAccessForTenant(locals.tenant),
    // The module gate answers for the calendar page; the same switch decides here.
    calendarOn: (await disabledModuleForPath('/calendar', readConfig(), locals)) === null,
  })
  return json({ success: true, data })
}
