// The visibility rule itself, pinned with the REAL role helper ($lib/auth) so the
// role hierarchy (ITAdmin inherits CouncilAdmin, CouncilAdmin inherits Member) is
// what the predicates actually see. Minutes that are not published are read by
// the unit's members and by council and IT administrators only.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { Role } from '$lib/auth/types'
import { evaluateApprover } from '$lib/governance/protocol-approval'

const h = vi.hoisted(() => ({ isMemberOf: vi.fn(), getOrgUnitIdsForUser: vi.fn() }))
vi.mock('./org-units-db', () => ({ isMemberOf: h.isMemberOf, getOrgUnitIdsForUser: h.getOrgUnitIdsForUser }))

import {
  canReadInternalPart,
  canSeeOrgUnit,
  canSeeProtocol,
  filterVisibleProtocols,
  filterVisiblePublished,
  seesAllGovernance,
  viewerCanReadInternalPart,
  viewerCanSeeProtocol,
  visiblePublishedWithoutMembership,
  visibleProtocolsWithoutMembership,
} from './visibility'

const CLOSED = { visibility: 'committee_only' as const }
const OPEN = { visibility: 'all_members' as const }
const GUEST = { id: 'guest', roles: [Role.Guest] }
const MEMBER = { id: 'member', roles: [Role.Member] }
const ADMIN = { id: 'admin', roles: [Role.CouncilAdmin] }
const IT = { id: 'it', roles: [Role.ITAdmin] }

beforeEach(() => {
  h.isMemberOf.mockReset().mockResolvedValue(false)
  h.getOrgUnitIdsForUser.mockReset().mockResolvedValue([])
})

// Every role, on and off the unit's roster, an open and a closed unit, every status.
// S = sees it, - = does not. The columns are draft, submitted, published.
const TABLE: ReadonlyArray<readonly [name: string, role: Role, onRoster: boolean, open: string, closed: string]> = [
  ['Guest, not on the roster', Role.Guest, false, '--S', '---'],
  ['Guest on the roster', Role.Guest, true, 'SSS', 'SSS'],
  ['Member, not on the roster', Role.Member, false, '--S', '---'],
  ['Member on the roster', Role.Member, true, 'SSS', 'SSS'],
  ['council admin, not on the roster', Role.CouncilAdmin, false, 'SSS', 'SSS'],
  ['council admin on the roster', Role.CouncilAdmin, true, 'SSS', 'SSS'],
  ['IT admin, not on the roster', Role.ITAdmin, false, 'SSS', 'SSS'],
  ['IT admin on the roster', Role.ITAdmin, true, 'SSS', 'SSS'],
]
const STATUSES = ['draft', 'submitted', 'published'] as const

describe('who reads the minutes of a unit, by status', () => {
  it.each(TABLE)('%s', async (_name, role, onRoster, open, closed) => {
    const viewer = { id: 'someone', roles: [role] }
    h.isMemberOf.mockResolvedValue(onRoster)
    h.getOrgUnitIdsForUser.mockResolvedValue(onRoster ? ['u'] : [])
    for (const [unit, expected] of [[OPEN, open], [CLOSED, closed]] as const) {
      const rows = STATUSES.map((status) => ({ status, committeeId: 'u', visibility: unit.visibility }))
      const wanted = STATUSES.filter((_s, i) => expected[i] === 'S')
      expect(STATUSES.filter((s) => canSeeProtocol(viewer, unit, s, onRoster)), unit.visibility).toEqual(wanted)
      const single: string[] = []
      for (const s of STATUSES) if (await viewerCanSeeProtocol(viewer, 'u', unit, s)) single.push(s)
      expect(single, unit.visibility).toEqual(wanted)
      expect((await filterVisibleProtocols(viewer, rows)).map((r) => r.status), unit.visibility).toEqual(wanted)
    }
  })
})

// Approving needs the text: whoever may approve submitted minutes (the publish route's own function,
// with a voting member being a person on the roster) reads them.
describe('whoever may approve the minutes reads them', () => {
  it.each(TABLE)('%s', (_name, role, onRoster) => {
    const viewer = { id: 'someone', roles: [role] }
    for (const voting of onRoster ? [true, false] : [false]) {
      const verdict = evaluateApprover(
        { created_by: 'author', submitted_by: 'submitter' },
        { userId: viewer.id, isAdmin: seesAllGovernance(viewer), isVotingMember: voting },
      )
      if (!verdict.ok) continue
      for (const unit of [OPEN, CLOSED]) expect(canSeeProtocol(viewer, unit, 'submitted', onRoster)).toBe(true)
    }
  })
})

// The internal part of the minutes is read by the unit's roster and the governance administrators,
// before and after publishing. The unit's visibility does not widen that circle.
describe('who reads the internal part of the minutes', () => {
  it.each(TABLE)('%s', async (_name, role, onRoster) => {
    const viewer = { id: 'someone', roles: [role] }
    const reads = onRoster || role === Role.CouncilAdmin || role === Role.ITAdmin
    h.isMemberOf.mockResolvedValue(onRoster)
    expect(canReadInternalPart(viewer, onRoster)).toBe(reads)
    expect(await viewerCanReadInternalPart(viewer, 'u')).toBe(reads)
  })

  it('a member outside the unit reads the published minutes of an open unit, not their internal part', () => {
    expect(canSeeProtocol(MEMBER, OPEN, 'published', false)).toBe(true)
    expect(canReadInternalPart(MEMBER, false)).toBe(false)
  })

  it('no session reads nothing, and nothing is looked up', async () => {
    expect(canReadInternalPart(null, true)).toBe(false)
    expect(await viewerCanReadInternalPart(undefined, 'u')).toBe(false)
    expect(h.isMemberOf).not.toHaveBeenCalled()
  })

  it('asks for the roster only when it could change the answer', async () => {
    expect(await viewerCanReadInternalPart(ADMIN, 'u')).toBe(true)
    expect(h.isMemberOf).not.toHaveBeenCalled()
    h.isMemberOf.mockResolvedValue(true)
    expect(await viewerCanReadInternalPart(MEMBER, 'u')).toBe(true)
    expect(h.isMemberOf).toHaveBeenCalledWith('u', 'member')
  })
})

describe('canSeeOrgUnit / canSeeProtocol', () => {
  it('no session sees nothing', () => {
    expect(canSeeOrgUnit(null, OPEN, true)).toBe(false)
    expect(canSeeProtocol(undefined, OPEN, 'published', true)).toBe(false)
  })

  it('CouncilAdmin and ITAdmin (role hierarchy) see everything', () => {
    for (const v of [ADMIN, IT]) {
      expect(seesAllGovernance(v)).toBe(true)
      expect(canSeeOrgUnit(v, CLOSED, false)).toBe(true)
      expect(canSeeProtocol(v, CLOSED, 'draft', false)).toBe(true)
    }
  })

  it('a Guest sees only published protocols of all_members units, never a unit roster', () => {
    expect(canSeeOrgUnit(GUEST, OPEN, false)).toBe(false)
    expect(canSeeProtocol(GUEST, OPEN, 'published', false)).toBe(true)
    expect(canSeeProtocol(GUEST, OPEN, 'draft', false)).toBe(false)
    expect(canSeeProtocol(GUEST, OPEN, 'submitted', false)).toBe(false)
    expect(canSeeProtocol(GUEST, CLOSED, 'published', false)).toBe(false)
  })

  it('a Member sees an all_members unit and its published minutes, and nothing of a foreign committee_only unit', () => {
    expect(canSeeOrgUnit(MEMBER, OPEN, false)).toBe(true)
    expect(canSeeProtocol(MEMBER, OPEN, 'published', false)).toBe(true)
    expect(canSeeProtocol(MEMBER, OPEN, 'draft', false)).toBe(false)
    expect(canSeeProtocol(MEMBER, OPEN, 'submitted', false)).toBe(false)
    expect(canSeeOrgUnit(MEMBER, CLOSED, false)).toBe(false)
    expect(canSeeProtocol(MEMBER, CLOSED, 'published', false)).toBe(false)
  })

  it('a unit member sees everything of their unit, whatever their realm role', () => {
    expect(canSeeOrgUnit(GUEST, CLOSED, true)).toBe(true)
    expect(canSeeProtocol(GUEST, CLOSED, 'draft', true)).toBe(true)
    expect(canSeeProtocol(MEMBER, CLOSED, 'draft', true)).toBe(true)
  })
})

describe('viewerCanSeeProtocol', () => {
  it('asks for membership only when it can change the answer', async () => {
    expect(await viewerCanSeeProtocol(MEMBER, 'u-open', OPEN, 'published')).toBe(true)
    expect(await viewerCanSeeProtocol(ADMIN, 'u-closed', CLOSED, 'draft')).toBe(true)
    expect(h.isMemberOf).not.toHaveBeenCalled()
    h.isMemberOf.mockResolvedValueOnce(true)
    expect(await viewerCanSeeProtocol(MEMBER, 'u-closed', CLOSED, 'draft')).toBe(true)
    expect(h.isMemberOf).toHaveBeenCalledWith('u-closed', 'member')
    expect(await viewerCanSeeProtocol(MEMBER, 'u-closed', CLOSED, 'draft')).toBe(false)
  })

  it('no session is refused without a query', async () => {
    expect(await viewerCanSeeProtocol(null, 'u-open', OPEN, 'published')).toBe(false)
    expect(h.isMemberOf).not.toHaveBeenCalled()
  })
})

describe('row filters', () => {
  const rows = [
    { id: 'c-draft', committeeId: 'u-closed', visibility: 'committee_only' as const, status: 'draft' as const },
    { id: 'c-pub', committeeId: 'u-closed', visibility: 'committee_only' as const, status: 'published' as const },
    { id: 'o-draft', committeeId: 'u-open', visibility: 'all_members' as const, status: 'draft' as const },
    { id: 'o-pub', committeeId: 'u-open', visibility: 'all_members' as const, status: 'published' as const },
  ]
  const ids = (xs: Array<{ id: string }>) => xs.map((x) => x.id)

  it('filterVisibleProtocols applies the rule per role with at most one membership query', async () => {
    expect(ids(await filterVisibleProtocols(GUEST, rows))).toEqual(['o-pub'])
    expect(ids(await filterVisibleProtocols(MEMBER, rows))).toEqual(['o-pub'])
    expect(ids(await filterVisibleProtocols(ADMIN, rows))).toEqual(['c-draft', 'c-pub', 'o-draft', 'o-pub'])
    expect(ids(await filterVisibleProtocols(null, rows))).toEqual([])
    h.getOrgUnitIdsForUser.mockReset().mockResolvedValue(['u-closed'])
    expect(ids(await filterVisibleProtocols(MEMBER, rows))).toEqual(['c-draft', 'c-pub', 'o-pub'])
    expect(h.getOrgUnitIdsForUser).toHaveBeenCalledTimes(1)
  })

  it('an admin needs no membership query', async () => {
    await filterVisibleProtocols(ADMIN, rows)
    expect(h.getOrgUnitIdsForUser).not.toHaveBeenCalled()
  })

  it('filterVisiblePublished treats every row as published', async () => {
    const pub = [
      { id: 'c', committeeId: 'u-closed', visibility: 'committee_only' as const },
      { id: 'o', committeeId: 'u-open', visibility: 'all_members' as const },
    ]
    expect(ids(await filterVisiblePublished(GUEST, pub))).toEqual(['o'])
    h.getOrgUnitIdsForUser.mockResolvedValue(['u-closed'])
    expect(ids(await filterVisiblePublished(GUEST, pub))).toEqual(['c', 'o'])
  })

  it('the fail-closed fallbacks keep only rows that need no membership', () => {
    // a failed membership look-up shows no unpublished minutes
    expect(ids(visibleProtocolsWithoutMembership(MEMBER, rows))).toEqual(['o-pub'])
    expect(ids(visibleProtocolsWithoutMembership(GUEST, rows))).toEqual(['o-pub'])
    expect(ids(visiblePublishedWithoutMembership(MEMBER, rows.filter((r) => r.status === 'published')))).toEqual(['o-pub'])
  })
})
