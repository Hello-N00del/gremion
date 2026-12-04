// @vitest-environment node
// People search for the command palette (searchMembers, basic view): the database is asked for the units
// of a whole page of candidates at once, not one person after the other.
//
// A page holds up to fifty accounts, so a lookup per candidate was up to fifty round trips (and one more per
// unit) for every typed query. The questions asked are counted here: one membership query per page read,
// the units loaded once for the whole search, and the viewer's own units asked for once. What a person
// finds does not change: search.test.ts holds that side.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { Role } from '$lib/auth/types'
import type { KeycloakAdminClient } from '$lib/server/keycloak-admin'

type Unit = { id: string; name: string; visibility: 'all_members' | 'committee_only' }
const UNITS: Unit[] = [
  { id: 'u-open', name: 'Offenes Gremium', visibility: 'all_members' },
  { id: 'u-closed', name: 'Geschlossenes Gremium', visibility: 'committee_only' },
]
const MEMBERSHIPS: Record<string, string[]> = {}

const h = vi.hoisted(() => ({
  getOrgUnitIdsForUser: vi.fn(),
  getOrgUnitIdsForUsers: vi.fn(),
  getOrgUnit: vi.fn(),
  listOrgUnits: vi.fn(),
}))
vi.mock('$lib/server/governance/org-units-db', () => ({
  getOrgUnitIdsForUser: h.getOrgUnitIdsForUser,
  getOrgUnitIdsForUsers: h.getOrgUnitIdsForUsers,
  getOrgUnit: h.getOrgUnit,
  listOrgUnits: h.listOrgUnits,
  listOrgUnitMembers: vi.fn(async () => []),
}))
vi.mock('$lib/server/observability/tenant-log', () => ({ tlog: vi.fn() }))

import { searchMembers } from './member-view'

const VIEWER = { id: 'viewer', roles: [Role.Member] }
const account = (n: number, last = 'Beispiel') => ({
  id: `acc-${n}`,
  username: `acc-${n}`,
  email: `acc-${n}@example.org`,
  firstName: `Person${n}`,
  lastName: last,
  enabled: true,
})

function realm(pages: Array<Array<ReturnType<typeof account>>>) {
  const listUsers = vi.fn(async (opts: { first?: number }) => pages[Math.floor((opts.first ?? 0) / 50)] ?? [])
  return { kc: { listUsers } as unknown as KeycloakAdminClient, listUsers }
}

beforeEach(() => {
  for (const k of Object.keys(MEMBERSHIPS)) delete MEMBERSHIPS[k]
  h.getOrgUnitIdsForUser.mockReset().mockImplementation(async (id: string) => MEMBERSHIPS[id] ?? [])
  h.getOrgUnitIdsForUsers.mockReset().mockImplementation(async (ids: readonly string[]) => new Map(ids.map((id) => [id, MEMBERSHIPS[id] ?? []])))
  h.getOrgUnit.mockReset().mockImplementation(async (id: string) => UNITS.find((u) => u.id === id) ?? null)
  h.listOrgUnits.mockReset().mockImplementation(async () => UNITS)
})

describe('people search asks the database for a page of candidates at once', () => {
  it('one membership query for the whole page, the units loaded once, no lookup per person', async () => {
    const page = Array.from({ length: 12 }, (_, i) => account(i))
    for (const a of page) MEMBERSHIPS[a.id] = ['u-open']
    const { kc } = realm([page])

    const hits = await searchMembers(kc, { words: ['beispiel'], adminView: false, viewer: VIEWER, limit: 5 })

    expect(hits).toHaveLength(5)
    expect(h.getOrgUnitIdsForUsers).toHaveBeenCalledTimes(1)
    expect(h.getOrgUnitIdsForUsers.mock.calls[0]![0]).toEqual(page.map((a) => a.id))
    // The viewer's own units are one question of their own, and no other per-person lookup is left.
    expect(h.getOrgUnitIdsForUser).toHaveBeenCalledTimes(1)
    expect(h.getOrgUnitIdsForUser).toHaveBeenCalledWith('viewer')
    expect(h.getOrgUnit).not.toHaveBeenCalled()
    expect(h.listOrgUnits).toHaveBeenCalledTimes(1)
  })

  it('a search that reads several pages asks once per page and loads the units once in all', async () => {
    // Page one: fifty accounts that sit in no unit (nobody qualifies); page two: three who do.
    const first = Array.from({ length: 50 }, (_, i) => account(i))
    const second = Array.from({ length: 3 }, (_, i) => account(100 + i))
    for (const a of second) MEMBERSHIPS[a.id] = ['u-open']
    const { kc, listUsers } = realm([first, second])

    const hits = await searchMembers(kc, { words: ['beispiel'], adminView: false, viewer: VIEWER, limit: 5 })

    expect(hits.map((p) => p.handle)).toEqual(['acc-100', 'acc-101', 'acc-102'])
    expect(listUsers).toHaveBeenCalledTimes(2)
    expect(h.getOrgUnitIdsForUsers).toHaveBeenCalledTimes(2)
    expect(h.getOrgUnit).not.toHaveBeenCalled()
    expect(h.listOrgUnits).toHaveBeenCalledTimes(1)
  })

  it('asks nothing about units when no candidate qualifies by name', async () => {
    const { kc } = realm([[account(1, 'Anders')]])
    const hits = await searchMembers(kc, { words: ['zzz'], adminView: false, viewer: VIEWER, limit: 5 })
    expect(hits).toEqual([])
    expect(h.getOrgUnitIdsForUsers).not.toHaveBeenCalled()
    expect(h.listOrgUnits).not.toHaveBeenCalled()
    // Nor about the viewer's own units: nothing is there to compare them with.
    expect(h.getOrgUnitIdsForUser).not.toHaveBeenCalled()
  })

  it('a viewer lookup that fails is reported once and the search goes on without it', async () => {
    const hidden = account(1)
    const open = account(2)
    MEMBERSHIPS[hidden.id] = ['u-closed']
    MEMBERSHIPS[open.id] = ['u-closed', 'u-open']
    MEMBERSHIPS['viewer'] = ['u-closed']
    h.getOrgUnitIdsForUser.mockRejectedValue(new Error('lookup failed'))
    const onViewerLookupFailed = vi.fn()
    const { kc } = realm([[hidden, open]])
    const hits = await searchMembers(kc, { words: ['beispiel'], adminView: false, viewer: VIEWER, limit: 5, onViewerLookupFailed })
    // Without the viewer's units a committee_only unit stays hidden.
    expect(hits.map((p) => [p.handle, p.units])).toEqual([['acc-2', ['Offenes Gremium']]])
    expect(onViewerLookupFailed).toHaveBeenCalledTimes(1)
  })

  it('a viewer lookup that works is not reported', async () => {
    const a = account(1)
    MEMBERSHIPS[a.id] = ['u-open']
    const onViewerLookupFailed = vi.fn()
    const { kc } = realm([[a]])
    await searchMembers(kc, { words: ['beispiel'], adminView: false, viewer: VIEWER, limit: 5, onViewerLookupFailed })
    expect(onViewerLookupFailed).not.toHaveBeenCalled()
  })

  it('shows the same units as before: a unit the viewer may not see is left out, a person with none left is too', async () => {
    const both = account(1)
    const hidden = account(2)
    MEMBERSHIPS[both.id] = ['u-closed', 'u-open']
    MEMBERSHIPS[hidden.id] = ['u-closed']
    const { kc } = realm([[both, hidden]])

    const hits = await searchMembers(kc, { words: ['beispiel'], adminView: false, viewer: VIEWER, limit: 5 })

    expect(hits).toEqual([{ handle: 'acc-1', name: 'Person1 Beispiel', email: null, units: ['Offenes Gremium'] }])
  })

  it('a unit the viewer sits in is shown, even when it is committee_only', async () => {
    const a = account(1)
    MEMBERSHIPS[a.id] = ['u-closed']
    MEMBERSHIPS['viewer'] = ['u-closed']
    const { kc } = realm([[a]])
    const hits = await searchMembers(kc, { words: ['beispiel'], adminView: false, viewer: VIEWER, limit: 5 })
    expect(hits.map((p) => p.units)).toEqual([['Geschlossenes Gremium']])
  })

  it('a membership query that fails fails the people kind, as the per-person lookups did', async () => {
    const a = account(1)
    MEMBERSHIPS[a.id] = ['u-open']
    h.getOrgUnitIdsForUsers.mockRejectedValueOnce(new Error('db down'))
    const { kc } = realm([[a]])
    await expect(searchMembers(kc, { words: ['beispiel'], adminView: false, viewer: VIEWER, limit: 5 })).rejects.toThrow('db down')
  })
})
