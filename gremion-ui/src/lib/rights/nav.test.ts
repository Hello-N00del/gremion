// The nav filter runs the REAL can() and the REAL evaluator; only the facts of the person and the rollout flag are stood in.
// (A mocked can() that ignores its scope argument hid that the unit-level admin rights were asked at 'customer'.)
import { vendorRoleFacts, type Facts, type GrantFact } from '@gremion/rights'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Role } from '$lib/auth/types'
import type { NavItem } from '$lib/components/layout/nav-schema'

const A = '0192f3e0-1a2b-7c3d-8e4f-00000000000a'
const B = '0192f3e0-1a2b-7c3d-8e4f-00000000000b'
const BODY_A = '0192f3e0-1a2b-7c3d-8e4f-0000000000a1'
const BODY_B = '0192f3e0-1a2b-7c3d-8e4f-0000000000b1'

const h = vi.hoisted(() => ({ source: 'app', rolloutFails: false, loads: 0, facts: new Map<string, unknown>() }))
vi.mock('$lib/server/rollout', () => ({
  getRollout: async () => {
    if (h.rolloutFails) throw new Error('unreadable')
    return h.source
  },
}))
vi.mock('./load', () => ({
  loadFacts: async (user: { id: string }) => {
    h.loads++
    return h.facts.get(user.id) ?? floor()
  },
}))
vi.mock('./shadow', () => ({ reportOnce: () => {} }))

function floor(): Facts {
  return { grants: [], unitBody: new Map(), verwaltungBodyId: null, roles: new Map(), now: new Date(), disabledModules: new Set(), votingUnits: new Set(), officeUnits: new Set(), accountActive: false }
}
const since = new Date(Date.now() - 86_400_000)
function facts(grants: GrantFact[]): Facts {
  return { ...floor(), accountActive: true, grants, unitBody: new Map([[A, BODY_A], [B, BODY_B]]), roles: vendorRoleFacts() }
}
/** A role held in one committee's body, restricted to that committee. */
const roleIn = (roleKey: string, bodyId: string, resourceId: string | null): GrantFact => ({ kind: 'role', roleKey, bodyId, resourceId, validFrom: since, validUntil: null, state: 'active' })
/** A bare capability grant in the body of committee A. */
const cap = (capabilityKey: string): GrantFact => ({ kind: 'capability', capabilityKey, bodyId: BODY_A, resourceId: A, validFrom: since, validUntil: null, state: 'active' })

import { filterNavByRights } from './nav'

const NAV: NavItem[] = [
  { kind: 'item', href: '/', label: 'Home', icon: 'home', role: Role.Guest },
  {
    kind: 'section', label: 'Verwaltung', children: [
      { kind: 'item', href: '/members', label: 'Members', icon: 'badge', role: Role.Member },
      { kind: 'item', href: '/members/roles', label: 'Roles', icon: 'key', right: 'idt.role.manage' },
      { kind: 'item', href: '/members/invite', label: 'Invite', icon: 'mail', right: 'idt.invite.send' },
    ],
  },
  { kind: 'section', label: 'Admin only', children: [{ kind: 'item', href: '/members/offices', label: 'Offices', icon: 'seat', right: 'idt.structure.manage' }] },
]
const user = { id: 'u1' }
const hrefs = (nav: NavItem[]): string[] => nav.flatMap((i) => (i.kind === 'section' ? hrefs(i.children) : [i.href]))

beforeEach(() => {
  h.source = 'app'
  h.rolloutFails = false
  h.loads = 0
  h.facts.clear()
})

describe('filterNavByRights', () => {
  it('a nav without a new entry is returned as it is and reads nothing', async () => {
    const plain = NAV.slice(0, 1)
    expect(await filterNavByRights(plain, user)).toEqual(plain)
    expect(h.loads).toBe(0)
  })

  it('the new entries are hidden while the roster is in the app tables, for a holder of every right', async () => {
    h.facts.set('u1', facts([cap('idt.role.manage'), cap('idt.invite.send'), cap('idt.structure.manage')]))
    expect(hrefs(await filterNavByRights(NAV, user))).toEqual(['/', '/members'])
    expect(h.loads).toBe(0)
  })

  it('once the roster is in the kernel an entry is shown to the holder of its right only; a section with no entry left goes', async () => {
    h.source = 'kernel'
    h.facts.set('u1', facts([cap('idt.role.manage')]))
    expect(hrefs(await filterNavByRights(NAV, user))).toEqual(['/', '/members', '/members/roles'])
    h.facts.set('u1', facts([cap('idt.structure.manage')]))
    expect(hrefs(await filterNavByRights(NAV, user))).toEqual(['/', '/members', '/members/offices'])
  })

  it('a committee admin (body_admin of one committee, no realm role) sees every unit-level admin entry; a plain member sees none', async () => {
    h.source = 'kernel'
    h.facts.set('u1', facts([roleIn('body_admin', BODY_A, A)]))
    h.facts.set('m1', facts([roleIn('member', BODY_A, null)]))
    expect(hrefs(await filterNavByRights(NAV, user))).toEqual(['/', '/members', '/members/roles', '/members/invite', '/members/offices'])
    expect(hrefs(await filterNavByRights(NAV, { id: 'm1' }))).toEqual(['/', '/members'])
    expect(hrefs(await filterNavByRights(NAV, { id: 'nobody' }))).toEqual(['/', '/members'])
  })

  it('a failing read hides the new entries and keeps every old one', async () => {
    h.source = 'kernel'
    h.rolloutFails = true
    h.facts.set('u1', facts([cap('idt.role.manage')]))
    expect(hrefs(await filterNavByRights(NAV, user))).toEqual(['/', '/members'])
  })

  it('a visitor with no id sees no new entry', async () => {
    h.source = 'kernel'
    h.facts.set('u1', facts([cap('idt.role.manage')]))
    expect(hrefs(await filterNavByRights(NAV, undefined))).toEqual(['/', '/members'])
  })
})
