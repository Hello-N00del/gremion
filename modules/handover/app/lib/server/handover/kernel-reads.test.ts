// @vitest-environment node
// The kernel reads of the proposals: the statements (tables, the dates as text, the id filter) and the mapping,
// with a stand-in for the database; and that an empty list asks nothing.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ calls: [] as { text: string; values: unknown[] }[], rows: [] as unknown[], error: null as Error | null }))
vi.mock('$lib/server/db', () => ({
  getDb: () => async (strings: TemplateStringsArray, ...values: unknown[]) => {
    h.calls.push({ text: strings.join('?'), values })
    if (h.error) throw h.error
    return h.rows
  },
}))
const resolveMany = vi.fn(async (ids: readonly string[]) => new Map(ids.map((id) => [id, `Name ${id}`])))
// the legacy statements are the app mode of the roster flag; the kernel mode is kernel-reads.kernel.test.ts
vi.mock('$lib/server/rollout', () => ({ getRollout: async () => 'app' }))
vi.mock('$lib/server/identity/display-names', () => ({ getDisplayNameResolver: () => ({ resolveMany }) }))

import { displayNamesOf, roleAssignmentsOfRoles, unitMembersWithTerm } from './kernel-reads'

const ROLE = '0192f0c4-2222-7000-8000-00000000000a'

beforeEach(() => {
  h.calls = []
  h.rows = []
  h.error = null
})

describe('kernel reads', () => {
  it('reads the assignments of the roles from role_assignments with the dates as text', async () => {
    h.rows = [{ id: 'x1', roleId: ROLE, userId: 'alice', startDate: '2026-04-01', endDate: null }]
    expect(await roleAssignmentsOfRoles([ROLE])).toEqual(h.rows)
    expect(h.calls[0]!.text).toMatch(/FROM role_assignments/)
    expect(h.calls[0]!.text).toMatch(/to_char\(end_date, 'YYYY-MM-DD'\)/)
    expect(h.calls[0]!.values).toContainEqual([ROLE])
  })

  it('reads the members with a term end from org_unit_members', async () => {
    h.rows = [{ orgUnitId: 'u1', userId: 'alice', termEnd: '2027-03-31' }]
    expect(await unitMembersWithTerm(['u1'])).toEqual(h.rows)
    expect(h.calls[0]!.text).toMatch(/FROM org_unit_members/)
    expect(h.calls[0]!.text).toMatch(/term_end IS NOT NULL/)
  })

  it('asks nothing for no ids', async () => {
    expect(await roleAssignmentsOfRoles([])).toEqual([])
    expect(await unitMembersWithTerm([])).toEqual([])
    expect(await displayNamesOf([])).toEqual(new Map())
    expect(h.calls).toEqual([])
    expect(resolveMany).not.toHaveBeenCalled()
  })

  it('a failing read is thrown, not an empty answer', async () => {
    h.error = new Error('db down')
    await expect(roleAssignmentsOfRoles([ROLE])).rejects.toThrow('db down')
    await expect(unitMembersWithTerm(['u1'])).rejects.toThrow('db down')
  })

  it('names come from the identity provider cache', async () => {
    expect(await displayNamesOf(['a', 'b'])).toEqual(new Map([['a', 'Name a'], ['b', 'Name b']]))
  })
})
