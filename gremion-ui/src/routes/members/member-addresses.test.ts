// @vitest-environment node
// Who is told a person's e-mail address by the member list: the person themself and whoever administers them (the council and IT admins
// for everybody, a committee's administrator for that committee's people). An ordinary member gets no other person's address, neither as
// the address field nor as a user name that is one (handle and name). Asked of the page's own load.
//
// The role helper ($lib/auth) and the rights wrapper ($lib/rights/check) are REAL here on purpose.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Role } from '$lib/auth/types'

interface Account { id: string; username: string; firstName?: string; lastName?: string; email: string; enabled: boolean }
const account = (id: string, username: string, email: string, firstName?: string, lastName?: string): Account => ({
  id, username, email, enabled: true, ...(firstName ? { firstName } : {}), ...(lastName ? { lastName } : {}),
})
const ANNA = account('uuid-anna', 'anna', 'anna@example.org', 'Anna', 'Berg')
const BEN = account('uuid-ben', 'ben', 'ben@example.org', 'Ben', 'Cole')
// their user name is their address: one without a name, one with a name
const NAMELESS = account('uuid-nameless', 'nameless@example.org', 'nameless@example.org')
const DORA = account('uuid-dora', 'dora@example.org', 'dora@example.org', 'Dora', 'Ember')
// a plain user name, but the address was typed in as the first name
const ELI = account('uuid-eli', 'eli', 'eli@example.org', 'eli@example.org', 'Frost')
const ACCOUNTS = [ANNA, BEN, NAMELESS, DORA, ELI]
const ADDRESSES = ACCOUNTS.map((a) => a.email)

const UNITS = [
  { id: 'u-a', name: 'Alpha', visibility: 'all_members' },
  { id: 'u-b', name: 'Beta', visibility: 'all_members' },
]
const MEMBERSHIPS: Record<string, string[]> = { 'uuid-anna': ['u-a'], 'uuid-ben': ['u-b'], 'uuid-nameless': ['u-a'], 'uuid-dora': ['u-a'], 'uuid-eli': ['u-a'] }

const h = vi.hoisted(() => ({ source: 'kernel' as 'kernel' | 'app', administers: new Map<string, string[]>() }))

vi.mock('$lib/server/keycloak-admin', () => {
  const kc = {
    listUsers: async () => ACCOUNTS,
    listUserRoles: async () => [{ name: 'member' }],
    listUserGroups: async () => [],
  }
  return { getKeycloakAdminClient: () => kc, getKeycloakAdminClientForCurrentTenant: () => kc }
})
vi.mock('$lib/server/governance/org-units-db', () => ({
  getOrgUnitIdsForUser: async (id: string) => MEMBERSHIPS[id] ?? [],
  getOrgUnit: async (id: string) => UNITS.find((u) => u.id === id) ?? null,
  listOrgUnitMembers: async () => [],
}))
vi.mock('$lib/server/rollout', () => ({ getRollout: async () => h.source }))
vi.mock('$lib/rights/can', () => {
  const holds = async (user: { id: string }, _right: string, scope: { unit: string } | string) =>
    typeof scope === 'object' && (h.administers.get(user.id) ?? []).includes(scope.unit)
  return { can: holds, canStrict: holds }
})
vi.mock('$lib/rights/mode', () => ({ rightsModeOf: async () => 'shadow' }))
vi.mock('$lib/rights/shadow', () => ({ shadowLog: async () => {}, reportOnce: () => {} }))
vi.mock('$lib/server/observability/tenant-log', () => ({ tlog: vi.fn() }))

import { load } from './+page.server'

interface Row { id: string; name: string; email: string | null }

async function seenBy(id: string, roles: Role[] = [Role.Member]): Promise<Row[]> {
  const data = (await load({ locals: { auth: async () => ({ user: { id, roles } }) } } as never)) as { members: Row[] }
  return data.members
}
const addressesIn = (answer: unknown): string[] => ADDRESSES.filter((a) => JSON.stringify(answer).includes(a))
const byName = (rows: Row[], name: string): Row | undefined => rows.find((r) => r.name === name)

beforeEach(() => {
  h.source = 'kernel'
  h.administers = new Map()
})

describe('the member list and e-mail addresses', () => {
  it('an ordinary member gets their own address and nobody else’s', async () => {
    const rows = await seenBy('uuid-ben')
    expect(addressesIn(rows)).toEqual([BEN.email])
    expect(byName(rows, 'Ben Cole')).toMatchObject({ id: 'ben', email: BEN.email })
    expect(byName(rows, 'Anna Berg')).toMatchObject({ id: 'anna', email: null })
  })

  it('a person whose user name is an address is listed by name, under a handle that is not the address', async () => {
    const rows = await seenBy('uuid-ben')
    const dora = byName(rows, 'Dora Ember')!
    expect(dora.id).toMatch(/^#[2-9A-Z]{8}$/)
    expect(dora.email).toBeNull()
    // without a name there is nothing to show but the address: left out, as in the people search
    expect(rows.map((r) => r.name).sort()).toEqual(['Anna Berg', 'Ben Cole', 'Dora Ember', 'Frost'])
    expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length)
  })

  it('a part of a name that is an address is left out of the name', async () => {
    const rows = await seenBy('uuid-ben')
    expect(rows.find((r) => r.id === ELI.username)).toMatchObject({ name: 'Frost', email: null })
    expect(addressesIn(rows)).toEqual([BEN.email])
  })

  it('the person themself keeps their row, their handle and their address', async () => {
    const rows = await seenBy('uuid-nameless')
    expect(rows.find((r) => r.id === NAMELESS.username)).toMatchObject({ name: NAMELESS.username, email: NAMELESS.email })
    expect(addressesIn(rows)).toEqual([NAMELESS.email])
  })

  it('a committee administrator gets the addresses of that committee’s people and no other', async () => {
    h.administers.set('uuid-ben', ['u-a'])
    const rows = await seenBy('uuid-ben')
    expect(addressesIn(rows).sort()).toEqual(ADDRESSES.slice().sort())
    h.administers.set('uuid-anna', ['u-b'])
    const other = await seenBy('uuid-anna')
    expect(addressesIn(other).sort()).toEqual([ANNA.email, BEN.email])
    // a handle that member administration resolves, for the people they may see the address of only
    expect(byName(rows, 'Dora Ember')!.id).toBe(DORA.username)
    expect(byName(other, 'Dora Ember')!.id).toMatch(/^#/)
  })

  it('while the roster is kept in the app there is no committee administrator: own address only', async () => {
    h.source = 'app'
    h.administers.set('uuid-ben', ['u-a'])
    expect(addressesIn(await seenBy('uuid-ben'))).toEqual([BEN.email])
  })

  it.each([
    ['a council admin', Role.CouncilAdmin],
    ['an IT admin', Role.ITAdmin],
  ])('%s gets every address, in both roster modes', async (_who, role) => {
    for (const source of ['app', 'kernel'] as const) {
      h.source = source
      const rows = await seenBy('uuid-admin', [role])
      expect(rows.map((r) => r.id).sort()).toEqual(ACCOUNTS.map((a) => a.username).sort())
      expect(addressesIn(rows).sort()).toEqual(ADDRESSES.slice().sort())
    }
  })
})
