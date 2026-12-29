// Which addresses above the current page the top bar's path may lead to ($lib/components/layout/crumbs.ts).
//
// An address counts only when all three hold, and in doubt it does not:
//   - a page of its own is served there: the current route id, cut at the same depth, has a +page.svelte. A folder
//     in between without one is no link, and neither is a route that only redirects. Below a rest parameter
//     ([...path]) every folder is that same route.
//   - this person may open it: the page-access rule of its top segment, the one the navigation follows.
//   - its module is served to this request.
import { canAccess } from '$lib/auth'
import type { Role } from '$lib/auth/types'

/** The route ids that have a page, the module routes the overlay places under src/routes included. */
const PAGE_ROUTES: ReadonlySet<string> = new Set(
  Object.keys(import.meta.glob('/src/routes/**/+page.svelte')).map(
    (file) => file.slice('/src/routes'.length, -'/+page.svelte'.length) || '/',
  ),
)

export interface CrumbPagesInput {
  routeId: string | null | undefined
  pathname: string
  roles: Role[]
  pageAccess: Record<string, Role>
  /** Whether the module that owns this address is switched off or not available. */
  isOff: (address: string) => Promise<boolean>
}

/** The addresses above the current page that lead somewhere, each written as in `pathname`. */
export async function openableAncestors({ routeId, pathname, roles, pageAccess, isOff }: CrumbPagesInput): Promise<string[]> {
  if (!routeId) return []
  const route = routeId.split('/').filter(Boolean)
  const path = pathname.split('/').filter(Boolean)
  // Every address above a page lies under the page's own top segment.
  const top = path[0]
  if (!top || !Object.hasOwn(pageAccess, top) || !canAccess(roles, top, pageAccess)) return []
  const rest = route.findIndex((segment) => segment.startsWith('[...'))
  const open: string[] = []
  for (let depth = 1; depth < path.length; depth++) {
    const above = rest >= 0 && depth > rest ? route.slice(0, rest + 1) : route.slice(0, depth)
    if (!PAGE_ROUTES.has(`/${above.join('/')}`)) continue
    const address = `/${path.slice(0, depth).join('/')}`
    if (!(await isOff(address))) open.push(address)
  }
  return open
}
