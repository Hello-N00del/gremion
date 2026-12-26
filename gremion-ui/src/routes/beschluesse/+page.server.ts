import type { PageServerLoad } from './$types'
import { hasRole, Role } from '$lib/auth'
import type { SessionUser } from '$lib/auth/types'
import {
  listBeschluesse,
  listChallengesForBeschluesse,
  type BeschlussChallengeRow,
} from '$lib/server/governance/protocols-db'
import {
  canSeeOrgUnit,
  filterVisiblePublished,
  visiblePublishedWithoutMembership,
} from '$lib/server/governance/visibility'
import { selectResolutions } from '$lib/server/governance/resolution-list'

// The Beschlussbuch lists the resolutions of published protocols: the passed
// ones and, told apart, the rejected and withdrawn ones (see
// protocols-db.listBeschluesse). The search, the filters and the pages come
// from the address and are applied to what the viewer may see. DB
// unavailability degrades to an empty list → the page says so.
//
// T6 (#320 contestability): rows now carry openChallengeCount for the
// 'Einspruch offen' badge. The per-challenge disposition data is loaded ONLY
// for CouncilAdmin sessions (same gate the surrounding pages use, e.g.
// votes/+page.server.ts:129) — non-admins never receive challenger identities.
function summarize(err: unknown): string {
  if (!(err instanceof Error)) return String(err)
  const code = (err as { code?: unknown }).code
  const suffix = typeof code === 'string' || typeof code === 'number' ? ` (code ${code})` : ''
  return `${err.name}: ${err.message}${suffix}`
}

export const load: PageServerLoad = async ({ locals, url }) => {
  const session = await locals.auth()
  const user = session?.user as SessionUser | undefined
  const isAdmin = !!user && hasRole(user.roles, Role.CouncilAdmin)
  const viewer = user ? { id: user.id, roles: user.roles ?? [] } : null

  // #439: both loads degrade to an empty list so the page still renders, but a
  // silent `.catch(() => [])` made a genuine query fault indistinguishable from
  // "nothing to show" — an admin with challenges awaiting disposition would be
  // told there are none. Log a summary (never the raw error: postgres.js
  // carries query + parameters on it, #458-2) before degrading. Each degraded
  // load also sets an `…Unavailable` flag so the page can say "could not be
  // loaded" instead of rendering the empty state as if there were nothing
  // (R28 review: a log line alone never reaches the admin looking at the page).
  let beschluesseUnavailable = false
  const rows = await listBeschluesse().catch((err) => {
    console.error('[beschluesse] listBeschluesse failed, degrading to empty:', summarize(err))
    beschluesseUnavailable = true
    return []
  })
  // R29-F104-KTWIN (kernel twin of F1-FIX-04 / S3#39, operator decision D-3):
  // the page is Guest-reachable, so the rows go through the ONE visibility rule
  // (governance/visibility.ts): a Guest and a Member see the all_members units'
  // resolutions, a Member also their own units', a CouncilAdmin everything. A
  // failed membership lookup fails CLOSED (only the rows that need no
  // membership stay) and is logged.
  const visible = await filterVisiblePublished(viewer, rows).catch((err) => {
    console.error('[beschluesse] membership lookup failed, showing only rows that need no membership:', summarize(err))
    return visiblePublishedWithoutMembership(viewer, rows)
  })
  let challengesUnavailable = false
  const challenges: readonly BeschlussChallengeRow[] = isAdmin
    ? await listChallengesForBeschluesse().catch((err) => {
        console.error('[beschluesse] listChallengesForBeschluesse failed, degrading to empty:', summarize(err))
        challengesUnavailable = true
        return []
      })
    : []

  // What a Guest is not offered: the link to the minutes, which are a page of the
  // committee (/members/committees/…), and filing an objection, which the server
  // takes from the member role and above only (POST …/challenges). Asked of the
  // one visibility rule: whoever sees an all_members unit as a unit holds that role.
  const hasMemberRole = canSeeOrgUnit(viewer, { visibility: 'all_members' }, false)

  return {
    ...selectResolutions(visible, url.searchParams, isAdmin),
    hasMemberRole,
    isAdmin,
    challenges,
    beschluesseUnavailable,
    challengesUnavailable,
  }
}
