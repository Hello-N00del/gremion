// @vitest-environment node
// Two people with the same name in the member directory and in the command palette: each gets a short mark (person-mark.ts). The mark is added
// after the list has been narrowed to what the viewer may see, so it never tells of a namesake who is not shown.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Role } from '$lib/auth/types'
import type { KeycloakAdminClient } from '$lib/server/keycloak-admin'
import { personMark } from './person-mark'

const UNITS = [
  { id: 'u-open', name: 'Open', visibility: 'all_members' as const },
  { id: 'u-closed', name: 'Closed', visibility: 'committee_only' as const },
]
const account = (id: string, username: string, firstName = 'Ada', lastName = 'Example') => ({ id, username, firstName, lastName, email: `${username}@example.org`, enabled: true })

const h = vi.hoisted(() => ({
  accounts: [] as { id: string; username: string; firstName: string; lastName: string; email: string; enabled: boolean }[],
  memberships: {} as Record<string, string[]>,
  viewerLookupFails: false,
}))

const kc = {
  listUserRoles: vi.fn(async () => [{ name: 'member' }]),
  listUserGroups: vi.fn(async () => [] as Array<{ name: string }>),
  listUsers: vi.fn(async () => h.accounts),
}
vi.mock('$lib/server/keycloak-admin', () => ({ getKeycloakAdminClientForCurrentTenant: () => kc }))
vi.mock('$lib/server/governance/org-units-db', () => ({
  getOrgUnitIdsForUser: vi.fn(async (id: string) => {
    if (h.viewerLookupFails && id.startsWith('viewer')) throw new Error('roster down')
    return h.memberships[id] ?? []
  }),
  getOrgUnitIdsForUsers: vi.fn(async (ids: readonly string[]) => new Map(ids.map((id) => [id, h.memberships[id] ?? []]))),
  getOrgUnit: vi.fn(async (id: string) => UNITS.find((u) => u.id === id) ?? null),
  listOrgUnits: vi.fn(async () => UNITS),
  listOrgUnitMembers: vi.fn(async () => []),
}))
vi.mock('$lib/server/observability/tenant-log', () => ({ tlog: vi.fn() }))

import { listMembers, searchMembers, visibleUnitNames } from './member-view'

const STRANGER = { id: 'viewer-stranger', roles: [Role.Member] }
const names = async (adminView: boolean, viewer = STRANGER) => (await listMembers({ adminView, viewer })).map((m) => m.name)
const search = async (adminView: boolean) =>
  (await searchMembers(kc as unknown as KeycloakAdminClient, { words: ['ada'], adminView, viewer: STRANGER, limit: 5 })).map((p) => p.name)

beforeEach(() => {
  h.accounts = [account('id-1', 'ada1'), account('id-2', 'ada2'), account('id-3', 'grace', 'Grace', 'Sample')]
  h.memberships = { 'id-1': ['u-open'], 'id-2': ['u-open'], 'id-3': ['u-open'] }
  h.viewerLookupFails = false
})

describe('namesakes in the member directory', () => {
  it.each([true, false])('are told apart, and nobody else changes (admin view: %s)', async (adminView) => {
    expect(await names(adminView)).toEqual([`Ada Example (${personMark('id-1')})`, `Ada Example (${personMark('id-2')})`, 'Grace Sample'])
  })

  it('a viewer who may not see the other one gets the plain name', async () => {
    h.memberships['id-2'] = ['u-closed']
    expect(await names(false)).toEqual(['Ada Example', 'Grace Sample'])
  })

  it('the account id stays out of the answer', async () => {
    expect(JSON.stringify(await listMembers({ adminView: true, viewer: STRANGER }))).not.toContain('id-1')
  })
})

describe('namesakes in the command palette', () => {
  it.each([true, false])('are told apart (admin view: %s)', async (adminView) => {
    h.accounts = [account('id-1', 'ada1'), account('id-2', 'ada2')]
    expect(await search(adminView)).toEqual([`Ada Example (${personMark('id-1')})`, `Ada Example (${personMark('id-2')})`])
  })

  it('the basic view gives no mark for a namesake who is not shown, and no address', async () => {
    h.accounts = [account('id-1', 'ada1'), account('id-2', 'ada2')]
    h.memberships['id-2'] = ['u-closed']
    const hits = await searchMembers(kc as unknown as KeycloakAdminClient, { words: ['ada'], adminView: false, viewer: STRANGER, limit: 5 })
    expect(hits.map((p) => p.name)).toEqual(['Ada Example'])
    expect(JSON.stringify(hits)).not.toContain('@')
  })
})

describe('visibleUnitNames', () => {
  it('names the committees of each person that the viewer may see', async () => {
    h.memberships = { 'id-1': ['u-open', 'u-closed'], 'id-2': ['u-closed'], 'viewer-insider': ['u-closed'] }
    expect([...(await visibleUnitNames(STRANGER, ['id-1', 'id-2']))]).toEqual([['id-1', ['Open']], ['id-2', []]])
    expect([...(await visibleUnitNames({ id: 'viewer-insider', roles: [Role.Member] }, ['id-2']))]).toEqual([['id-2', ['Closed']]])
  })

  it('a viewer without the member role sees only committees of their own, never a closed one they are not in', async () => {
    h.memberships = { 'id-1': ['u-open', 'u-closed'], 'viewer-committee-admin': ['u-open'] }
    expect((await visibleUnitNames({ id: 'viewer-committee-admin', roles: [] }, ['id-1'])).get('id-1')).toEqual(['Open'])
  })

  it('hides the closed ones when the committees of the viewer cannot be read', async () => {
    h.memberships = { 'id-1': ['u-open', 'u-closed'] }
    h.viewerLookupFails = true
    expect((await visibleUnitNames(STRANGER, ['id-1'])).get('id-1')).toEqual(['Open'])
  })
})
