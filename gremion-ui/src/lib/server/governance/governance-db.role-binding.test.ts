// governance-db.role-binding.test.ts -- the org-unit binding of committee roles,
// without a database: getRoleInUnit asks for the role AND its org unit in one
// query, and the 'mandate.revoked' audit act names the org unit of the role.
import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({
  queries: [] as Array<{ text: string; values: unknown[] }>,
  rows: [] as unknown[],
  audit: vi.fn(),
}))

function fakeSql(strings: TemplateStringsArray, ...values: unknown[]) {
  h.queries.push({ text: strings.join('?'), values })
  return Promise.resolve(h.rows)
}

vi.mock('../db', () => ({
  getDb: () => Object.assign(fakeSql, { begin: async (cb: (tx: unknown) => unknown) => cb(fakeSql) }),
}))
vi.mock('$lib/server/audit-db', () => ({ writeAuditEntry: h.audit }))
// these tests pin the legacy SQL: the roster source is `app` (the kernel readers have their own suites)
vi.mock('$lib/server/rollout', () => ({ getRollout: async () => 'app' }))
// the write fence has its own suites (roster/write-fence.integration.test.ts); here it only hands the legacy SQL a runner, so the SQL is what is pinned
vi.mock('$lib/server/roster/write-fence', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/server/roster/write-fence')>()),
  rosterWrite: async (tx: unknown, h: { app(tx: unknown): Promise<unknown> }) => h.app(tx ?? (await import('../db')).getDb()),
}))

const { getRoleInUnit, revokeMandate } = await import('./governance-db')

const UNIT = '00000000-0000-4000-8000-0000000000a1'
const ROLE = '00000000-0000-4000-8000-0000000000b1'

beforeEach(() => {
  h.queries.length = 0
  h.rows = []
  h.audit.mockReset()
})

describe('getRoleInUnit', () => {
  it('filters on the role id and the org unit id together and returns null when nothing matches', async () => {
    expect(await getRoleInUnit(UNIT, ROLE)).toBeNull()
    expect(h.queries).toHaveLength(1)
    expect(h.queries[0]!.text).toMatch(/committee_roles/)
    expect(h.queries[0]!.text).toMatch(/org_unit_id/)
    expect(h.queries[0]!.values).toEqual([ROLE, UNIT])
  })

  it('returns the role row when the query matches', async () => {
    const role = { id: ROLE, org_unit_id: UNIT, name: 'Kassenwart' }
    h.rows = [role]
    expect(await getRoleInUnit(UNIT, ROLE)).toBe(role)
  })
})

describe('revokeMandate audit act', () => {
  it('records the org unit of the recalled role next to the assignment, reason and revoker', async () => {
    const assignment = {
      id: 'assignment-1', role_id: ROLE, user_keycloak_id: 'holder',
      start_date: new Date('2026-01-01'), end_date: new Date('2027-01-01'),
    }
    await revokeMandate(assignment as never, 'Beschluss 2026/42', 'admin', UNIT)
    expect(h.audit).toHaveBeenCalledTimes(1)
    const entry = h.audit.mock.calls[0]![0] as { field: string; newValue: string }
    expect(entry.field).toBe('mandate.revoked')
    expect(JSON.parse(entry.newValue)).toEqual({
      assignmentId: 'assignment-1', reason: 'Beschluss 2026/42', revokedBy: 'admin', orgUnitId: UNIT,
    })
  })
})
