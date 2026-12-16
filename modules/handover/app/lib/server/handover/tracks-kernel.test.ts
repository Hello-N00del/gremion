// @vitest-environment node
// The roster read behind a role binding: the offices of every unit, through the roster port, give the unit of each
// role. The port is faked, so what is asserted is what the read asks and what it makes of the rows. A role id is the
// id the port returns: the legacy id of an office that existed at the cutover, the seat id of one created after it.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const ROLE_1 = 'd1d1d1d1-d1d1-4d1d-8d1d-d1d1d1d1d1d1' // an office that existed at the cutover (its legacy id)
const ROLE_2 = '0192f0c4-2222-7000-8000-00000000000a' // an office created after the cutover (its seat id)
const UNIT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const UNIT_C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'

const state = vi.hoisted(() => ({
  asked: [] as string[],
  units: [] as { id: string; name: string }[],
  roles: new Map<string, { id: string; name: string; org_unit_id: string }[]>(),
  failure: null as Error | null,
}))

vi.mock('$lib/server/governance/org-units-db', () => ({
  getOrgUnit: async () => null,
  getOrgUnitIdsForUser: async () => [],
  listOrgUnits: async () => {
    state.asked.push('listOrgUnits')
    if (state.failure) throw state.failure
    return state.units
  },
}))
vi.mock('$lib/server/governance/governance-db', () => ({
  listRoles: async (unitId: string) => {
    state.asked.push(`roles:${unitId}`)
    if (state.failure) throw state.failure
    return state.roles.get(unitId) ?? []
  },
}))

const { kernelRoleUnits } = await import('./tracks-service')

beforeEach(() => {
  state.asked = []
  state.units = [{ id: UNIT_A, name: 'A' }, { id: UNIT_C, name: 'C' }]
  state.roles = new Map([
    [UNIT_A, [{ id: ROLE_1, name: 'Vorsitz', org_unit_id: UNIT_A }]],
    [UNIT_C, [{ id: ROLE_2, name: 'Kasse', org_unit_id: UNIT_C }]],
  ])
  state.failure = null
})

describe('kernelRoleUnits', () => {
  it('asks the roster port for the offices of every unit and answers role id -> unit id, for a stored legacy id and a later seat id alike', async () => {
    const map = await kernelRoleUnits([ROLE_1, ROLE_2])
    expect(state.asked).toEqual(['listOrgUnits', `roles:${UNIT_A}`, `roles:${UNIT_C}`])
    expect(map.get(ROLE_1)).toBe(UNIT_A)
    expect(map.get(ROLE_2)).toBe(UNIT_C)
  })

  it('a role the roster does not have is absent, and no ids ask nothing', async () => {
    expect((await kernelRoleUnits([ROLE_1, '0192f0c4-9999-7000-8000-000000000999'])).has('0192f0c4-9999-7000-8000-000000000999')).toBe(false)
    state.asked = []
    expect((await kernelRoleUnits([])).size).toBe(0)
    expect(state.asked).toEqual([])
  })

  it('a failing read is thrown, never an empty map', async () => {
    state.failure = new Error('roster unreadable')
    await expect(kernelRoleUnits([ROLE_1])).rejects.toThrow('roster unreadable')
  })
})
