// @vitest-environment node
// The offices and the people of the roster as the handover module reads them: only through the roster port (the
// legacy shapes and ids of org-units-db and governance-db, which answer from the legacy tables or the kernel model
// by the customer's roster flag), never from a table of its own.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  units: [] as { id: string; name: string }[],
  roles: new Map<string, { id: string; name: string; org_unit_id: string }[]>(),
  members: new Map<string, { user_keycloak_id: string }[]>(),
  calls: [] as string[],
  failure: null as Error | null,
}))

vi.mock('$lib/server/governance/org-units-db', () => ({
  listOrgUnits: async () => {
    h.calls.push('listOrgUnits')
    if (h.failure) throw h.failure
    return h.units
  },
  listOrgUnitMembers: async (unitId: string) => {
    h.calls.push(`members:${unitId}`)
    if (h.failure) throw h.failure
    return h.members.get(unitId) ?? []
  },
}))
vi.mock('$lib/server/governance/governance-db', () => ({
  listRoles: async (unitId: string) => {
    h.calls.push(`roles:${unitId}`)
    if (h.failure) throw h.failure
    return h.roles.get(unitId) ?? []
  },
}))
vi.mock('$lib/server/db', () => ({ getDb: () => () => Promise.reject(new Error('the handover module reads no roster table itself')) }))

import { allOffices, knownPeopleOf } from './roster-reads'

const A = '0192f0c4-1111-7000-8000-00000000000a'
const B = '0192f0c4-1111-7000-8000-00000000000b'
const OLD_ID = 'd1d1d1d1-d1d1-4d1d-8d1d-d1d1d1d1d1d1' // a legacy office id (the seat's app id)
const NEW_ID = '0192f0c4-2222-7000-8000-00000000000a' // an office created after the cutover: its seat id

beforeEach(() => {
  h.units = [{ id: A, name: 'Vorstand' }, { id: B, name: 'Referat' }]
  h.roles = new Map([
    [A, [{ id: OLD_ID, name: 'Vorsitz', org_unit_id: A }, { id: NEW_ID, name: 'Kasse', org_unit_id: A }]],
    [B, [{ id: '0192f0c4-2222-7000-8000-00000000000b', name: 'Vorsitz', org_unit_id: B }]],
  ])
  h.members = new Map()
  h.calls = []
  h.failure = null
})

describe('allOffices', () => {
  it('lists every office of every unit with the ids the port returns (a stored legacy id and a seat id of a later office both)', async () => {
    const offices = await allOffices()
    expect(offices.map((o) => [o.id, o.name, o.orgUnitId])).toEqual([
      [OLD_ID, 'Vorsitz', A],
      [NEW_ID, 'Kasse', A],
      ['0192f0c4-2222-7000-8000-00000000000b', 'Vorsitz', B],
    ])
    expect(h.calls).toEqual(['listOrgUnits', `roles:${A}`, `roles:${B}`])
  })

  it('a unit without an office adds none; no unit at all is an empty list', async () => {
    h.roles.delete(B)
    expect((await allOffices()).map((o) => o.orgUnitId)).toEqual([A, A])
    h.units = []
    expect(await allOffices()).toEqual([])
  })

  it('a failing read is thrown, never an empty list', async () => {
    h.failure = new Error('roster unreadable')
    await expect(allOffices()).rejects.toThrow('roster unreadable')
  })
})

describe('knownPeopleOf', () => {
  it('lists every person of the roster once with all their units, in the order of the person', async () => {
    h.members = new Map([
      [A, [{ user_keycloak_id: 'bob' }, { user_keycloak_id: 'alice' }]],
      [B, [{ user_keycloak_id: 'alice' }]],
    ])
    expect(await knownPeopleOf(2000)).toEqual([
      { userId: 'alice', unitIds: [A, B] },
      { userId: 'bob', unitIds: [A] },
    ])
  })

  it('stops at the limit and survives a person listed twice in one unit', async () => {
    h.members = new Map([[A, [{ user_keycloak_id: 'carla' }, { user_keycloak_id: 'bob' }, { user_keycloak_id: 'alice' }, { user_keycloak_id: 'alice' }]]])
    expect((await knownPeopleOf(2)).map((p) => p.userId)).toEqual(['alice', 'bob'])
    expect((await knownPeopleOf(10))[0]).toEqual({ userId: 'alice', unitIds: [A] })
  })

  it('a failing read is thrown', async () => {
    h.failure = new Error('roster unreadable')
    await expect(knownPeopleOf(10)).rejects.toThrow('roster unreadable')
  })
})
