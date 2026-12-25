// @vitest-environment node
// Who is told a person's e-mail address by the committee members answer: the person themself and whoever administers them (the council
// and IT admins, and the administrator of this committee). Sitting in the same committee is not administering it. A user name that is
// an address counts as that address.
//
// The role helper ($lib/auth) and the rights wrapper ($lib/rights/check) are REAL here on purpose.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Role } from '$lib/auth/types'

const UNIT = '00000000-0000-4000-8000-0000000000c1'
const OTHER = '00000000-0000-4000-8000-0000000000c2'

const ACCOUNTS: Record<string, { id: string; username: string; firstName?: string; lastName?: string; email: string }> = {
  'kc-anna': { id: 'kc-anna', username: 'anna', firstName: 'Anna', lastName: 'Berg', email: 'anna@example.org' },
  'kc-ben': { id: 'kc-ben', username: 'ben', firstName: 'Ben', lastName: 'Cole', email: 'ben@example.org' },
  'kc-nameless': { id: 'kc-nameless', username: 'nameless@example.org', email: 'nameless@example.org' },
}
const ADDRESSES = Object.values(ACCOUNTS).map((a) => a.email)

const h = vi.hoisted(() => ({ source: 'kernel' as 'kernel' | 'app', administers: new Map<string, string[]>() }))

vi.mock('$lib/server/governance/org-units-db', () => ({
  getOrgUnit: async (id: string) => ({ id, name: 'Alpha', visibility: 'all_members' }),
  isMemberOf: async (_unit: string, userId: string) => userId in ACCOUNTS,
  listOrgUnitMembers: async (unitId: string) => Object.keys(ACCOUNTS).map((id, i) => ({ id: `m${i}`, org_unit_id: unitId, user_keycloak_id: id, voting: true })),
}))
vi.mock('$lib/server/governance/provisioning/orchestrator', () => ({ addMember: vi.fn() }))
vi.mock('$lib/server/keycloak-admin', () => ({ getKeycloakAdminClient: () => ({ getUser: async (id: string) => ACCOUNTS[id] }) }))
vi.mock('$lib/server/rollout', () => ({ getRollout: async () => h.source }))
vi.mock('$lib/rights/can', () => ({
  canStrict: async (user: { id: string }, _right: string, scope: { unit: string }) => (h.administers.get(user.id) ?? []).includes(scope.unit),
}))
vi.mock('$lib/rights/shadow', () => ({ shadowLog: async () => {}, reportOnce: () => {} }))

import { GET } from './+server'

interface Row { user_keycloak_id: string; name: string | null; email: string | null }

async function answer(id: string, roles: Role[] = [Role.Member], unit = UNIT): Promise<{ status: number; rows: Row[]; text: string }> {
  const res = (await GET({ params: { id: unit }, locals: { auth: async () => ({ user: { id, roles } }) } } as never)) as Response
  const text = await res.text()
  return { status: res.status, rows: (JSON.parse(text) as { data?: Row[] }).data ?? [], text }
}
const addressesIn = (text: string): string[] => ADDRESSES.filter((a) => text.includes(a))

beforeEach(() => {
  h.source = 'kernel'
  h.administers = new Map()
})

describe('GET committee members and e-mail addresses', () => {
  it('a member of the committee gets their own address and nobody else’s', async () => {
    const { rows, text } = await answer('kc-ben')
    expect(addressesIn(text)).toEqual(['ben@example.org'])
    expect(rows.find((r) => r.user_keycloak_id === 'kc-anna')).toMatchObject({ name: 'Anna Berg', email: null })
  })

  it('a member outside the committee gets no address', async () => {
    const { rows, text } = await answer('kc-stranger')
    expect(rows).toHaveLength(3)
    expect(addressesIn(text)).toEqual([])
  })

  it('a person without a name whose user name is an address is shown by a mark', async () => {
    const { rows } = await answer('kc-ben')
    expect(rows.find((r) => r.user_keycloak_id === 'kc-nameless')!.name).toMatch(/^#[2-9A-Z]{4}$/)
  })

  it('the administrator of this committee gets every address of it, of another committee only their own', async () => {
    h.administers.set('kc-ben', [UNIT])
    const own = await answer('kc-ben')
    expect(addressesIn(own.text)).toEqual(ADDRESSES)
    expect(own.rows.find((r) => r.user_keycloak_id === 'kc-nameless')!.name).toBe('nameless@example.org')
    expect(addressesIn((await answer('kc-ben', [Role.Member], OTHER)).text)).toEqual(['ben@example.org'])
  })

  it('while the roster is kept in the app there is no committee administrator', async () => {
    h.source = 'app'
    h.administers.set('kc-ben', [UNIT])
    expect(addressesIn((await answer('kc-ben')).text)).toEqual(['ben@example.org'])
  })

  it.each([
    ['a council admin', Role.CouncilAdmin],
    ['an IT admin', Role.ITAdmin],
  ])('%s gets every address, in both roster modes', async (_who, role) => {
    for (const source of ['app', 'kernel'] as const) {
      h.source = source
      expect(addressesIn((await answer('kc-admin', [role])).text)).toEqual(ADDRESSES)
    }
  })

  it('a guest is refused', async () => {
    const { status, text } = await answer('kc-guest', [Role.Guest])
    expect(status).toBe(403)
    expect(addressesIn(text)).toEqual([])
  })
})
