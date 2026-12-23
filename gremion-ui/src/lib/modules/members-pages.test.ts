// The members section's admin pages (user management): four path-level page entries of the governance manifest, decided by
// their right and by no role, and the two rail entries of the pages that exist in this tree.
import { describe, expect, it } from 'vitest'
import { composePageAccess, composePathPages } from './registry'
import { navSchema, type NavItem } from '$lib/components/layout/nav-schema'
import { matchPathPage } from '$lib/rights/page-guard'

const leaves = (items: readonly NavItem[]): Extract<NavItem, { kind: 'item' }>[] =>
  items.flatMap((i) => (i.kind === 'section' ? leaves(i.children) : [i]))

const PAGES = [
  ['members/roles', 'idt.role.manage'],
  ['members/offices', 'idt.role.manage'],
  ['members/invite', 'idt.invite.send'],
  ['members/pending', 'idt.invite.send'],
] as const

describe('members admin page entries', () => {
  it.each(PAGES)('%s is a path-level entry decided by %s alone', (segment, right) => {
    const page = composePathPages().find((p) => p.segment === segment)
    expect(page).toEqual({ segment, right })
    expect(Object.keys(composePageAccess())).not.toContain(segment)
  })

  it('a page below roles or offices is decided by the same entry, never by the members segment', () => {
    const pages = composePathPages()
    expect(matchPathPage('/members/roles/[key]', pages)?.segment).toBe('members/roles')
    expect(matchPathPage('/members/offices/[id]', pages)?.segment).toBe('members/offices')
  })

  it('the rail offers roles and offices by right, with no role gate, next to the members entry', () => {
    const items = leaves(navSchema)
    for (const [href, label] of [['/members/roles', 'Rollen'], ['/members/offices', 'Ämter']] as const) {
      const item = items.find((i) => i.href === href)
      expect(item, href).toBeDefined()
      expect(item!.right).toBe('idt.role.manage')
      expect(item!.role).toBeUndefined()
      expect(item!.label).toBe(label)
    }
  })
})
