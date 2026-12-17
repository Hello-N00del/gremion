// Review Focus 4 (user management, U5): no page and no nav item may stay on the old check unseen.
//
//  - every PAGE_ACCESS key of every manifest, and every nav item that declares a role, has a `#page:` / `#nav:` site in the
//    check map, and a page that carries a right carries the right the map names;
//  - a page with a minRole either carries its `right` or is listed in the pending-pages array of its module. The arrays are
//    exact: a page listed there that carries its right (or no longer exists) fails, so the list can only shrink;
//  - the gate a page declares equals the old gate of its site (so the differences the equivalence test of @gremion/rights
//    pins in the golden are the differences of this page, and no others).
import { CHECK_MAP, describeGate, role as roleGate } from '@gremion/rights'
import { describe, expect, it } from 'vitest'
import { composePageAccess, composePathPages, MODULE_MANIFESTS } from '$lib/modules/registry'
import { navSchema, type NavItem } from '$lib/components/layout/nav-schema'
import { RIGHTS_MODULES } from './mode'

const pendingFiles = import.meta.glob<{ PENDING_PAGES: readonly string[] }>('./pending-pages/*.ts', { eager: true })
const PENDING = Object.entries(pendingFiles).flatMap(([file, m]) => m.PENDING_PAGES.map((segment) => ({ file, segment })))

const pageSites = new Map(CHECK_MAP.filter((c) => c.site.includes('#page:')).map((c) => [c.site.slice(c.site.indexOf('#page:') + 6), c]))
const navSites = new Map(CHECK_MAP.filter((c) => c.site.includes('#nav:')).map((c) => [c.site.slice(c.site.indexOf('#nav:') + 5), c]))

const allPages = MODULE_MANIFESTS.flatMap((m) => m.pages.map((p) => ({ manifest: m.id, ...p })))
const topPages = allPages.filter((p) => !p.segment.includes('/'))

function* leaves(items: readonly NavItem[]): Generator<Extract<NavItem, { kind: 'item' }>> {
  for (const i of items) {
    if (i.kind === 'section') yield* leaves(i.children)
    else yield i
  }
}

describe('every declared page has a site in the check map', () => {
  it('every PAGE_ACCESS key has a #page site, and the pages with a minRole are exactly the keys', () => {
    const keys = Object.keys(composePageAccess()).sort()
    expect(keys).toEqual(topPages.filter((p) => p.minRole !== undefined).map((p) => p.segment).sort())
    for (const k of keys) expect(pageSites.has(k), `no #page:${k} site in the check map`).toBe(true)
  })

  it('a page that carries a right carries the right its site names, and its declared role is the site old gate', () => {
    for (const p of topPages.filter((x) => x.right !== undefined)) {
      const site = pageSites.get(p.segment)
      expect(site, p.segment).toBeDefined()
      expect(p.right, `${p.segment}: right differs from ${site!.site}`).toBe(site!.right)
      expect(p.minRole, p.segment).toBeDefined()
      expect(describeGate(roleGate(p.minRole as never)), `${p.segment}: the declared minRole is not the old gate of ${site!.site}`).toBe(describeGate(site!.legacy))
    }
  })

  it('every nav item that declares a role has a #nav site; one that declares a right declares the right of the site', () => {
    const problems: string[] = []
    for (const item of leaves(navSchema)) {
      if (item.role === undefined) continue
      const site = navSites.get(item.href)
      if (site === undefined) problems.push(`no #nav:${item.href} site in the check map`)
      else if (item.right !== undefined && item.right !== site.right) problems.push(`${item.href}: right ${item.right} differs from ${site.site}`)
    }
    expect(problems).toEqual([])
  })
})

describe('pages still on the old check are listed, exactly', () => {
  const withRoleNoRight = topPages.filter((p) => p.minRole !== undefined && p.right === undefined).map((p) => p.segment)

  it('every page with a minRole and no right is in a pending-pages array', () => {
    const pending = new Set(PENDING.map((p) => p.segment))
    expect(withRoleNoRight.filter((s) => !pending.has(s)), 'pages decided by minRole alone and listed nowhere').toEqual([])
  })

  it('every pending page exists and has no right yet (the list only shrinks)', () => {
    for (const { file, segment } of PENDING) expect(withRoleNoRight, `${file}: ${segment} is not a page without a right`).toContain(segment)
    expect(new Set(PENDING.map((p) => p.segment)).size, 'a page listed twice').toBe(PENDING.length)
  })

  it('there is one pending-pages file per module of the check map, no other', () => {
    expect(Object.keys(pendingFiles).map((f) => f.replace('./pending-pages/', '').replace('.ts', '')).sort()).toEqual([...RIGHTS_MODULES])
  })

  it('every kernel page carries its right: the kernel list is empty', () => {
    expect(pendingFiles['./pending-pages/kernel.ts']!.PENDING_PAGES).toEqual([])
  })
})

describe('path-level page entries', () => {
  it('carry a right and no role, and are not PAGE_ACCESS keys', () => {
    const access = composePageAccess()
    for (const p of composePathPages()) {
      expect(p.right, p.segment).toBeDefined()
      expect(p.minRole, p.segment).toBeUndefined()
      expect(Object.keys(access)).not.toContain(p.segment)
    }
  })
})
