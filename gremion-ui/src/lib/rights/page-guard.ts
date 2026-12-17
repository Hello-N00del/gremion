// The page guard (user management, U5): which top-level page decides a request, and by what.
//
// Until now hooks.server.ts decided by the FIRST path segment alone (`segment = path.split('/')[1]`, then canAccess over the
// PAGE_ACCESS map the manifests compose). That cannot express a page below a segment that a committee admin with no realm
// role must open (`/members/roles`, `/members/committees/<id>`): the segment entry `members` needs the role Member, and the admin
// is turned away before any right is asked. So:
//
//  1. a PATH-level page entry (a manifest page whose segment holds a slash) is matched against the route id first, longest first.
//     It decides alone (the segment entry is not asked for that request):
//       - with `rightMode: 'legacy-or-can'` the old gate of its first segment admits as before and can() may admit more;
//       - without it the page is new, has no old gate and is decided by can(); while `roster.source = 'app'` it is not served
//         (the visitor is sent to /members): idt holds no roster before the cutover.
//  2. otherwise the segment entry decides. A page that carries a `right` goes through checkRight (shadow, or decide); a page
//     without one is decided by the role it declares, exactly as before.
//
// The old gate is always `canAccess` over the tenant's page-access map, so the PAGE_ACCESS golden and the per-tenant role
// vocabulary keep their meaning.
import { CHECK_MAP, type RightKey } from '@gremion/rights'
import { canAccess } from '$lib/auth'
import type { Role } from '$lib/auth/types'
import { MODULE_MANIFESTS, composePathPages, isPathPage } from '$lib/modules/registry'
import type { ModulePage } from '$lib/modules/types'
import { getRollout } from '$lib/server/rollout'
import type { CheckScope } from './can'
import { checkRight, type RightCheckUser, type RightEvent } from './check'
import { reportOnce } from './shadow'

export type PageVerdict = { allow: true } | { allow: false; to?: string }

export interface PageGuardInput {
  event: RightEvent & { route?: { id: string | null }; params?: Readonly<Record<string, string>> }
  user: RightCheckUser
  /** The decoded request path. */
  path: string
  /** The tenant's page-access map (the old gate). */
  pageAccess: Record<string, Role>
  /** Test seams; product code passes none. */
  pages?: readonly ModulePage[]
  pathPages?: readonly ModulePage[]
}

const PAGE_SITE = new Map<string, { site: string; module: string }>(
  CHECK_MAP.filter((c) => c.site.includes('#page:')).map((c) => [c.site.slice(c.site.indexOf('#page:') + 6), { site: c.site, module: c.module }]),
)

const allPages = (): ModulePage[] => MODULE_MANIFESTS.flatMap((m) => m.pages)

/** The site and the module of a page's first segment; a page the check map does not know belongs to the kernel. */
function siteOf(segment: string): { site: string; module: string } {
  return PAGE_SITE.get(segment) ?? { site: `page:${segment}`, module: 'kernel' }
}

/** The longest path-level entry that is a prefix of the route id, or undefined. */
export function matchPathPage(routeId: string | null, pathPages: readonly ModulePage[]): ModulePage | undefined {
  if (routeId === null) return undefined
  let best: ModulePage | undefined
  for (const p of pathPages) {
    const prefix = `/${p.segment}`
    if (routeId !== prefix && !routeId.startsWith(`${prefix}/`)) continue
    if (best === undefined || p.segment.length > best.segment.length) best = p
  }
  return best
}

export async function pageVerdict(input: PageGuardInput): Promise<PageVerdict> {
  const { event, user, path, pageAccess } = input
  const segment = path.split('/')[1] || 'dashboard'
  const oldGate = (roles: Role[]): boolean => canAccess(roles, segment, pageAccess)
  // a page about one committee names it by a route parameter; any other path page is asked as 'held in any unit': a committee
  // admin holds the unit-level admin rights (roles, invite, structure) of their own committee, never at scope 'customer'
  const scopeOf = (page: ModulePage): CheckScope =>
    page.unitParam === undefined ? 'any-unit' : { unit: event.params?.[page.unitParam] ?? '' }

  const pathPage = matchPathPage(event.route?.id ?? null, input.pathPages ?? composePathPages())
  if (pathPage !== undefined) {
    const right = pathPage.right as RightKey | undefined
    if (right === undefined) return { allow: false } // a path entry without a right is a manifest fault: closed
    const { module } = siteOf(segment)
    const spec = { right, scope: scopeOf(pathPage), site: `page:${pathPage.segment}`, module }
    if (pathPage.rightMode === 'legacy-or-can') {
      return { allow: await checkRight(event, user, { ...spec, legacy: oldGate, mode: 'legacy-or-can' }) }
    }
    // a new page: no old gate. Not served before the cutover, decided by can() after it.
    try {
      if ((await getRollout('roster.source')) !== 'kernel') return { allow: false, to: '/members' }
    } catch (err) {
      reportOnce(`page:${pathPage.segment}`, `roster source unreadable at page ${pathPage.segment}, denying`, err)
      return { allow: false }
    }
    return { allow: await checkRight(event, user, spec) }
  }

  const page = (input.pages ?? allPages()).find((p) => !isPathPage(p) && p.segment === segment)
  if (page?.right !== undefined) {
    const { site, module } = siteOf(segment)
    return { allow: await checkRight(event, user, { right: page.right, scope: scopeOf(page), legacy: oldGate, site, module, mode: page.rightMode }) }
  }
  return { allow: canAccess(user.roles, segment, pageAccess) }
}
