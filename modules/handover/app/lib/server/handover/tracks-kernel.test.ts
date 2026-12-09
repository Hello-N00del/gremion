// @vitest-environment node
// The kernel read behind a role binding: committee_roles gives the unit of each role. The database handle is
// faked, so what is asserted is what the read asks and what it makes of the rows.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const ROLE_1 = 'd1d1d1d1-d1d1-4d1d-8d1d-d1d1d1d1d1d1'
const ROLE_2 = 'd2d2d2d2-d2d2-4d2d-8d2d-d2d2d2d2d2d2'
const UNIT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const UNIT_C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'

const state = vi.hoisted(() => ({
  queries: [] as { text: string; values: unknown[] }[],
  rows: [] as { id: string; org_unit_id: string }[],
  failure: null as Error | null,
}))

vi.mock('$lib/server/db', () => {
  const fakeSql = (first: unknown, ...values: unknown[]) => {
    if (Array.isArray(first) && 'raw' in first) {
      state.queries.push({ text: first.join('?'), values })
      return state.failure ? Promise.reject(state.failure) : Promise.resolve(state.rows)
    }
    return { list: first }
  }
  return { getDb: () => fakeSql }
})

const { kernelRoleUnits } = await import('./tracks-service')

beforeEach(() => {
  state.queries.length = 0
  state.rows = []
  state.failure = null
})

describe('kernelRoleUnits', () => {
  it('asks the kernel for committee_roles and answers role id -> unit id', async () => {
    state.rows = [
      { id: ROLE_1, org_unit_id: UNIT_A },
      { id: ROLE_2, org_unit_id: UNIT_C },
    ]
    const map = await kernelRoleUnits([ROLE_1, ROLE_2])
    expect(state.queries).toHaveLength(1)
    expect(state.queries[0]!.text).toMatch(/FROM committee_roles WHERE id IN/)
    expect(state.queries[0]!.values).toEqual([{ list: [ROLE_1, ROLE_2] }])
    expect(map.get(ROLE_1)).toBe(UNIT_A)
    expect(map.get(ROLE_2)).toBe(UNIT_C)
  })

  it('a role the kernel does not have is absent, and no ids ask nothing', async () => {
    state.rows = [{ id: ROLE_1, org_unit_id: UNIT_A }]
    expect((await kernelRoleUnits([ROLE_1, ROLE_2])).has(ROLE_2)).toBe(false)
    state.queries.length = 0
    expect((await kernelRoleUnits([])).size).toBe(0)
    expect(state.queries).toHaveLength(0)
  })

  it('a failing read is thrown, never an empty map', async () => {
    state.failure = new Error('kernel db down')
    await expect(kernelRoleUnits([ROLE_1])).rejects.toThrow('kernel db down')
  })
})
