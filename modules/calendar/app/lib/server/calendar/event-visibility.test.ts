// Who sees the date of a calendar event: the rule over roles, roster, kind of committee and the public flag,
// and the two look-ups behind it (how many are made, and what a failed one leaves visible).
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Role } from '$lib/auth'
import type { Viewer } from '$lib/server/governance/visibility'

const h = vi.hoisted(() => ({ listOrgUnits: vi.fn(), getOrgUnitIdsForUser: vi.fn() }))
vi.mock('$lib/server/governance/org-units-db', () => ({
  listOrgUnits: h.listOrgUnits,
  getOrgUnitIdsForUser: h.getOrgUnitIdsForUser,
}))

import { visibleEvent, visibleEvents } from './event-visibility'

const OPEN = 'unit-open'
const CLOSED = 'unit-closed'
const UNITS = [
  { id: OPEN, visibility: 'all_members' },
  { id: CLOSED, visibility: 'committee_only' },
]

const ROLES = { guest: [Role.Guest], member: [Role.Guest, Role.Member], councilAdmin: [Role.CouncilAdmin], itAdmin: [Role.ITAdmin] }
const KINDS = { none: [], open: [OPEN], closed: [CLOSED], both: [OPEN, CLOSED] }

interface Case {
  role: keyof typeof ROLES
  onRoster: boolean
  kind: keyof typeof KINDS
  isPublic: boolean
  seen: boolean
}

const CASES: Case[] = []
for (const role of Object.keys(ROLES) as (keyof typeof ROLES)[]) {
  for (const onRoster of [false, true]) {
    for (const kind of Object.keys(KINDS) as (keyof typeof KINDS)[]) {
      for (const isPublic of [false, true]) {
        // Hidden in one case only: a closed committee alone, not public, seen by somebody outside it who is no admin.
        const seen = !(kind === 'closed' && !isPublic && !onRoster && (role === 'guest' || role === 'member'))
        CASES.push({ role, onRoster, kind, isPublic, seen })
      }
    }
  }
}

const event = (over: Partial<{ id: string; committeeIds: string[]; isPublic: boolean; createdBy: string; source: 'manual' | 'helios' }> = {}) => ({
  id: 'ev',
  committeeIds: [CLOSED],
  isPublic: false,
  createdBy: 'kc-maker',
  source: 'manual' as const,
  ...over,
})
const viewer = (roles: Role[], id = 'kc-viewer'): Viewer => ({ id, roles })
const MEMBER = viewer(ROLES.member)

describe('visibleEvents', () => {
  beforeEach(() => {
    h.listOrgUnits.mockReset().mockResolvedValue(UNITS)
    h.getOrgUnitIdsForUser.mockReset().mockResolvedValue([])
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  it.each(CASES)('$role, on the roster: $onRoster, committees: $kind, public: $isPublic -> seen: $seen', async (c) => {
    h.getOrgUnitIdsForUser.mockResolvedValue(c.onRoster ? [CLOSED] : [])
    const got = await visibleEvents(viewer(ROLES[c.role]), [event({ committeeIds: KINDS[c.kind], isPublic: c.isPublic })])
    expect(got.length).toBe(c.seen ? 1 : 0)
  })

  it('shows the person who made an event that event', async () => {
    expect(await visibleEvents(viewer(ROLES.member, 'kc-maker'), [event()])).toHaveLength(1)
  })

  it('answers nothing without a viewer, and asks nothing', async () => {
    for (const nobody of [null, undefined]) {
      expect(await visibleEvents(nobody, [event({ committeeIds: [] }), event({ isPublic: true })])).toEqual([])
    }
    expect(h.listOrgUnits).not.toHaveBeenCalled()
    expect(h.getOrgUnitIdsForUser).not.toHaveBeenCalled()
  })

  it('treats a committee the list does not name as not public', async () => {
    expect(await visibleEvents(MEMBER, [event({ committeeIds: ['unit-unknown'] })])).toEqual([])
  })

  it('keeps the order and asks each look-up once for a whole list', async () => {
    const events = [event({ id: 'a', committeeIds: [OPEN] }), event({ id: 'b' }), event({ id: 'c', committeeIds: [] }), event({ id: 'd' })]
    expect((await visibleEvents(MEMBER, events)).map((e) => e.id)).toEqual(['a', 'c'])
    expect(h.listOrgUnits).toHaveBeenCalledTimes(1)
    expect(h.getOrgUnitIdsForUser).toHaveBeenCalledTimes(1)
  })

  it('asks nothing when no answer can depend on it', async () => {
    await visibleEvents(viewer(ROLES.councilAdmin), [event()])
    await visibleEvents(MEMBER, [event({ committeeIds: [] }), event({ isPublic: true })])
    await visibleEvents(viewer(ROLES.member, 'kc-maker'), [event()])
    await visibleEvents(MEMBER, [])
    expect(h.listOrgUnits).not.toHaveBeenCalled()
    expect(h.getOrgUnitIdsForUser).not.toHaveBeenCalled()
  })

  it('takes memberships the caller already holds instead of asking again', async () => {
    expect(await visibleEvents(MEMBER, [event()], { memberOf: new Set([CLOSED]) })).toHaveLength(1)
    expect(await visibleEvents(MEMBER, [event()], { memberOf: new Set() })).toEqual([])
    expect(h.getOrgUnitIdsForUser).not.toHaveBeenCalled()
  })

  it('after a failed membership look-up hides the dates of closed committees and no others, and says so', async () => {
    h.getOrgUnitIdsForUser.mockRejectedValue(new Error('down'))
    const onLookupFailed = vi.fn()
    const events = [event({ id: 'closed' }), event({ id: 'open', committeeIds: [OPEN] }), event({ id: 'none', committeeIds: [] })]
    const got = await visibleEvents(MEMBER, events, { onLookupFailed })
    expect(got.map((e) => e.id)).toEqual(['open', 'none'])
    expect(onLookupFailed).toHaveBeenCalledTimes(1)
    expect(console.error).toHaveBeenCalled()
  })

  it('after a failed committee look-up treats every committee as closed', async () => {
    h.listOrgUnits.mockRejectedValue(new Error('down'))
    h.getOrgUnitIdsForUser.mockResolvedValue([CLOSED])
    const onLookupFailed = vi.fn()
    const events = [event({ id: 'own-unit' }), event({ id: 'open', committeeIds: [OPEN] }), event({ id: 'none', committeeIds: [] })]
    const got = await visibleEvents(MEMBER, events, { onLookupFailed })
    expect(got.map((e) => e.id)).toEqual(['own-unit', 'none'])
    expect(onLookupFailed).toHaveBeenCalledTimes(1)
  })
})

// Who is entitled to vote can be outside the committee, so an election's dates are not the committee's alone.
describe("a date the election automation entered (source 'helios')", () => {
  const election = event({ id: 'election', source: 'helios' })

  beforeEach(() => {
    h.listOrgUnits.mockReset().mockResolvedValue(UNITS)
    h.getOrgUnitIdsForUser.mockReset().mockResolvedValue([])
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  it.each(Object.entries(ROLES))('is seen by everybody signed in, on no roster: %s', async (_role, roles) => {
    expect(await visibleEvents(viewer(roles), [election])).toEqual([election])
  })

  it('needs no look-up, and is seen while both look-ups fail', async () => {
    h.listOrgUnits.mockRejectedValue(new Error('down'))
    h.getOrgUnitIdsForUser.mockRejectedValue(new Error('down'))
    expect(await visibleEvent(MEMBER, election)).toBe(election)
    expect(h.listOrgUnits).not.toHaveBeenCalled()
    expect(h.getOrgUnitIdsForUser).not.toHaveBeenCalled()
  })

  it('is told by its source alone: a date of the type "Wahl" entered by hand follows the committee', async () => {
    const byHand = { ...event({ id: 'by-hand' }), title: 'Wahl — Abstimmung beginnt', eventTypeName: 'Wahl' }
    expect(await visibleEvents(viewer(ROLES.guest), [byHand])).toEqual([])
    expect(await visibleEvents(MEMBER, [byHand, election])).toEqual([election])
  })

  it('is not answered without a viewer', async () => {
    expect(await visibleEvents(null, [election])).toEqual([])
  })
})

describe('an event left out while a look-up is failing', () => {
  const EVENTS = {
    public: event({ id: 'public', isPublic: true }),
    own: event({ id: 'own', createdBy: 'kc-viewer' }),
    none: event({ id: 'none', committeeIds: [] }),
    open: event({ id: 'open', committeeIds: [OPEN] }),
    closed: event({ id: 'closed' }),
  }
  type Kind = keyof typeof EVENTS
  // what each failed look-up leaves open for a member on no roster
  const OUTCOMES: [string, Record<Kind, 'seen' | 'unchecked' | 'hidden'>][] = [
    ['nothing', { public: 'seen', own: 'seen', none: 'seen', open: 'seen', closed: 'hidden' }],
    ['memberships', { public: 'seen', own: 'seen', none: 'seen', open: 'seen', closed: 'unchecked' }],
    ['committees', { public: 'seen', own: 'seen', none: 'seen', open: 'unchecked', closed: 'unchecked' }],
  ]

  beforeEach(() => {
    h.listOrgUnits.mockReset().mockResolvedValue(UNITS)
    h.getOrgUnitIdsForUser.mockReset().mockResolvedValue([])
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  it.each(OUTCOMES)('failing: %s', async (failing, outcomes) => {
    if (failing === 'memberships') h.getOrgUnitIdsForUser.mockRejectedValue(new Error('down'))
    if (failing === 'committees') h.listOrgUnits.mockRejectedValue(new Error('down'))
    for (const [kind, expected] of Object.entries(outcomes)) {
      const stored = EVENTS[kind as Kind]
      const one = await visibleEvent(MEMBER, stored)
      expect([kind, one === 'unchecked' ? 'unchecked' : one === null ? 'hidden' : 'seen']).toEqual([kind, expected])
      const onLeftOutUnchecked = vi.fn()
      await visibleEvents(MEMBER, [stored], { onLeftOutUnchecked })
      expect([kind, onLeftOutUnchecked.mock.calls.length]).toEqual([kind, expected === 'unchecked' ? 1 : 0])
    }
  })

  it('answers "no event" for none, also while the look-ups fail', async () => {
    h.listOrgUnits.mockRejectedValue(new Error('down'))
    h.getOrgUnitIdsForUser.mockRejectedValue(new Error('down'))
    expect(await visibleEvent(MEMBER, null)).toBeNull()
  })
})
