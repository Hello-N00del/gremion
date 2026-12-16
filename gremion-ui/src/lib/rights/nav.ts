// The nav filter of the rights core (user management, U5). An entry that declares a `right` and no `role` is a NEW admin entry
// (roles, offices, invite, pending): it has no old gate and no place before the roster is moved, so
//  - while `roster.source` is `app` it is hidden for everybody, and
//  - once it is `kernel` it is shown to the person who holds the right in any unit or for the whole customer ('any-unit': a
//    committee admin holds the unit-level admin rights of their own committee only).
// Entries with a role keep their role gate (filterNavForSession). A nav without such an entry costs nothing here: no flag is
// read and no fact is loaded. A failing read hides the new entries (fail closed) and never removes an old one.
import type { RightKey } from '@gremion/rights'
import type { NavItem } from '$lib/components/layout/nav-schema'
import { getRollout } from '$lib/server/rollout'
import { can } from './can'
import { reportOnce } from './shadow'

const isNewEntry = (i: NavItem): i is NavItem & { right: RightKey } => i.right !== undefined && i.role === undefined

function collect(items: readonly NavItem[], into: Set<RightKey>): void {
  for (const i of items) {
    if (isNewEntry(i)) into.add(i.right)
    if (i.kind === 'section') collect(i.children, into)
  }
}

function prune(items: readonly NavItem[], shown: ReadonlySet<RightKey>): NavItem[] {
  const out: NavItem[] = []
  for (const i of items) {
    if (isNewEntry(i) && !shown.has(i.right)) continue
    if (i.kind === 'section') {
      const children = prune(i.children, shown)
      if (children.length === 0 && i.children.length > 0) continue
      out.push({ ...i, children })
    } else out.push(i)
  }
  return out
}

export async function filterNavByRights(nav: readonly NavItem[], user: { id: string } | undefined): Promise<NavItem[]> {
  const wanted = new Set<RightKey>()
  collect(nav, wanted)
  if (wanted.size === 0) return [...nav]
  const shown = new Set<RightKey>()
  try {
    if (user !== undefined && user.id !== '' && (await getRollout('roster.source')) === 'kernel') {
      for (const right of wanted) if (await can(user, right, 'any-unit')) shown.add(right)
    }
  } catch (err) {
    reportOnce('nav', 'rights nav filter failed, the new entries stay hidden', err)
    shown.clear()
  }
  return prune(nav, shown)
}
