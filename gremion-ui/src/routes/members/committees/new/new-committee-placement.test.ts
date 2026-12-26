// P2.2-data (#202) Task 10: the members/committees/new form action validates
// the submitted kind against the TENANT catalog (loadOrgSchema()), not the
// hardcoded council/committee/group triple, and enforces the shared
// validateCreatePlacement rules (council parent stays forced null; a committee
// without a parent is rejected with the validator message).
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { Role } from '$lib/auth'
import type { OrgSchema } from '$lib/server/governance/org-schema'

const { mockListOrgUnits, mockCreateOrgUnit, mockDeleteOrgUnit, mockGetOrgUnit } = vi.hoisted(() => ({
  mockListOrgUnits: vi.fn(),
  mockCreateOrgUnit: vi.fn(),
  mockDeleteOrgUnit: vi.fn(),
  mockGetOrgUnit: vi.fn(),
}))
const { mockProvision, mockDeprovision } = vi.hoisted(() => ({
  mockProvision: vi.fn(),
  mockDeprovision: vi.fn(),
}))
const { mockWriteAuditEntry } = vi.hoisted(() => ({ mockWriteAuditEntry: vi.fn() }))
const { mockLoadOrgSchema } = vi.hoisted(() => ({ mockLoadOrgSchema: vi.fn() }))

// the unit project has no database: the rollout flag reads `app` (the old gate decides), can() answers nothing, the shadow log is silent
vi.mock('$lib/server/rollout', async (orig) => (await import('$lib/server/governance/testing/route-gate')).rolloutAsApp(await orig()))
vi.mock('$lib/rights/can', async () => (await import('$lib/server/governance/testing/route-gate')).canNothing())
vi.mock('$lib/rights/shadow', async (orig) => (await import('$lib/server/governance/testing/route-gate')).shadowSilent(await orig()))
vi.mock('$lib/server/roster/unit-writer', async () => (await import('$lib/server/governance/testing/route-gate')).committeeWriterMock((...a: never[]) => mockCreateOrgUnit(...a), (...a: never[]) => mockDeleteOrgUnit(...a)))
vi.mock('$lib/server/governance/org-units-db', () => ({
  listOrgUnits: mockListOrgUnits,
  createOrgUnit: mockCreateOrgUnit,
  deleteOrgUnit: mockDeleteOrgUnit,
  getOrgUnit: mockGetOrgUnit,
}))
vi.mock('$lib/server/governance/provisioning/orchestrator', () => ({
  provisionOrgUnit: mockProvision,
  deprovisionOrgUnit: mockDeprovision,
  wantedSubsystems: vi.fn().mockReturnValue([]),
}))
// P0.3a (merged from master): the create is transactional — createOrgUnit(tx, …)
// + enqueueResources(tx, …) inside getDb().begin. Mirror committees-access.test.ts.
vi.mock('$lib/server/governance/provisioning/ledger', () => ({
  enqueueResources: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('$lib/server/db', () => ({
  getDb: () => ({ begin: async (fn: (tx: unknown) => unknown) => fn({}) }),
}))
vi.mock('$lib/server/audit-db', () => ({ writeAuditEntry: mockWriteAuditEntry }))
// Keep the REAL validators/messages (no drift); only the DB loader is mocked.
vi.mock('$lib/server/governance/org-schema', async (importOriginal) => {
  const actual = await importOriginal<typeof import('$lib/server/governance/org-schema')>()
  return { ...actual, loadOrgSchema: mockLoadOrgSchema }
})

import { GREMION_ORG_SCHEMA } from '$lib/server/governance/org-schema'
import { actions } from './+page.server'

/** A municipal tenant catalog — carries a kind OUTSIDE the StuRa triple. */
const MUNICIPAL_SCHEMA: OrgSchema = {
  kinds: {
    council:          { key: 'council',          label: 'Gemeinderat',  childTerm: null, allowedParentKinds: [],          canBeRoot: true, rootMin: 1, rootMax: 1,    sortOrder: 0 },
    district_council: { key: 'district_council', label: 'Ortschaftsrat', childTerm: null, allowedParentKinds: [],          canBeRoot: true, rootMin: 0, rootMax: null, sortOrder: 1 },
    committee:        { key: 'committee',        label: 'Ausschuss',    childTerm: null, allowedParentKinds: ['council'], canBeRoot: false, rootMin: 0, rootMax: 0,   sortOrder: 2 },
  },
}

function actionEvent(fields: Record<string, string>) {
  const form = new FormData()
  for (const [k, v] of Object.entries(fields)) form.set(k, v)
  return {
    locals: {
      auth: async () => ({
        user: { id: 'u-admin', roles: [Role.CouncilAdmin], groups: [], email: 'a@example.org', name: 'Admin' },
      }),
    },
    request: { formData: async () => form },
  } as never
}

beforeEach(() => {
  mockListOrgUnits.mockReset()
  mockCreateOrgUnit.mockReset()
  mockDeleteOrgUnit.mockReset().mockResolvedValue(undefined)
  mockGetOrgUnit.mockReset()
  mockProvision.mockReset()
  mockDeprovision.mockReset().mockResolvedValue(undefined)
  mockWriteAuditEntry.mockReset().mockResolvedValue(undefined)
  mockLoadOrgSchema.mockReset().mockResolvedValue(GREMION_ORG_SCHEMA)
})

describe('members/committees/new action — tenant-catalog kinds + placement (#202 Task 10)', () => {
  it("rejects a kind that is not in the tenant catalog with fail(400) 'Ungültige Art.'", async () => {
    const result = (await actions.default(actionEvent({ name: 'Fraktion X', kind: 'fraktion' }))) as {
      status: number
      data: { error: string }
    }
    expect(result.status).toBe(400)
    expect(result.data.error).toBe('Ungültige Art.')
    expect(mockCreateOrgUnit).not.toHaveBeenCalled()
  })

  it('accepts a tenant-catalog kind beyond the hardcoded triple (district_council → created)', async () => {
    mockLoadOrgSchema.mockResolvedValue(MUNICIPAL_SCHEMA)
    mockCreateOrgUnit.mockResolvedValue({ id: 'ou-dc', name: 'Ortschaftsrat Nord' })
    mockProvision.mockResolvedValue({ overall: 'ok', subsystems: [] })
    let redirected: { status?: number } | null = null
    try {
      await actions.default(actionEvent({ name: 'Ortschaftsrat Nord', kind: 'district_council' }))
    } catch (e) {
      redirected = e as { status?: number }
    }
    expect(redirected?.status).toBe(303)
    // P0.3a: tx-first overload — createOrgUnit(tx, data)
    expect(mockCreateOrgUnit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ kind: 'district_council', parentId: null })
    )
  })

  it('forces the parent to null for a council (unchanged behavior)', async () => {
    mockCreateOrgUnit.mockResolvedValue({ id: 'ou-c', name: 'StuRa' })
    mockProvision.mockResolvedValue({ overall: 'ok', subsystems: [] })
    let redirected: { status?: number } | null = null
    try {
      await actions.default(
        actionEvent({ name: 'StuRa', kind: 'council', parentId: '11111111-1111-4111-8111-111111111111' })
      )
    } catch (e) {
      redirected = e as { status?: number }
    }
    expect(redirected?.status).toBe(303)
    // P0.3a: tx-first overload — createOrgUnit(tx, data)
    expect(mockCreateOrgUnit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ kind: 'council', parentId: null })
    )
  })

  it('rejects a committee with no parent via the shared validator message (fail 400)', async () => {
    const result = (await actions.default(actionEvent({ name: 'Referat X', kind: 'committee' }))) as {
      status: number
      data: { error: string }
    }
    expect(result.status).toBe(400)
    expect(result.data.error).toContain("kind 'committee' cannot be a root")
    expect(mockCreateOrgUnit).not.toHaveBeenCalled()
  })
})

// U10b item 11: a failed roster write is a catalogue sentence, never a code; a write that may have been done hands the committee id back.
describe('members/committees/new action — a failed roster write', () => {
  async function failWith(err: unknown, fields: Record<string, string> = { name: 'Referat X', kind: 'council' }) {
    mockCreateOrgUnit.mockRejectedValue(err)
    return (await actions.default(actionEvent(fields))) as { status: number; data: { error: string; committeeId?: string; outcomeUnknown?: boolean } }
  }

  it('an unknown outcome: the sentence says to look first, and the committee id comes back for the repeat', async () => {
    const { RosterPortError } = await import('$lib/server/roster/write-fence')
    const { m } = await import('$lib/i18n/paraglide/messages.js')
    const r = await failWith(new RosterPortError('outcome_unknown', { committeeId: '00000000-0000-7000-8000-000000000001' }))
    expect(r.status).toBe(502)
    expect(r.data).toEqual({ error: m['roster.error.outcomeUnknown'](), outcomeUnknown: true, committeeId: '00000000-0000-7000-8000-000000000001' })
  })

  it('a fresh login is required, a refusal of the kernel and an unreachable kernel each have their own sentence; none shows a code', async () => {
    const { KernelWriteError } = await import('$lib/server/roster/kernel-writes')
    const { m } = await import('$lib/i18n/paraglide/messages.js')
    const up = await failWith(new KernelWriteError('STEP_UP_REQUIRED', 401, { problem: 'insufficient-user-authentication' }))
    expect([up.status, up.data.error]).toEqual([401, m['roster.error.stepUp']()])
    const no = await failWith(new KernelWriteError('unit_scope', 403, { problem: 'unit-scope' }))
    expect([no.status, no.data.error]).toEqual([403, m['roster.error.notAllowed']()])
    const down = await failWith(new KernelWriteError('kernel_unavailable', 503, { problem: 'customer-unavailable' }))
    expect([down.status, down.data.error]).toEqual([503, m['roster.error.unavailable']()])
    for (const r of [up, no, down]) expect(r.data.error).not.toMatch(/unit_scope|kernel_|STEP_UP/)
  })

  it('an error nobody maps stays an error', async () => {
    mockCreateOrgUnit.mockRejectedValue(new Error('boom'))
    await expect(actions.default(actionEvent({ name: 'Referat X', kind: 'council' }))).rejects.toThrow('boom')
  })
})

// A new committee starts closed: only the form's explicit "Öffentlich" opens it.
describe('members/committees/new action — who may see the new committee', () => {
  async function written(fields: Record<string, string>) {
    mockCreateOrgUnit.mockResolvedValue({ id: 'ou-c', name: 'StuRa' })
    mockProvision.mockResolvedValue({ overall: 'ok', subsystems: [] })
    // a success is a thrown redirect; a returned fail() leaves the writer uncalled, which the tests see as undefined
    await Promise.resolve(actions.default(actionEvent({ name: 'StuRa', kind: 'council', ...fields }))).catch((e: { status?: number }) => {
      if (e.status !== 303) throw e
    })
    return (mockCreateOrgUnit.mock.lastCall?.[1] as { visibility?: string } | undefined)?.visibility
  }

  it('writes committee_only when the request names no visibility', async () => {
    expect(await written({})).toBe('committee_only')
  })

  it('writes all_members when the form says so', async () => {
    expect(await written({ visibility: 'all_members' })).toBe('all_members')
  })

  it('writes committee_only for the closed choice and for a value it does not know', async () => {
    expect(await written({ visibility: 'committee_only' })).toBe('committee_only')
    expect(await written({ visibility: 'everybody' })).toBe('committee_only')
  })

  const ofVisibility = () => mockWriteAuditEntry.mock.calls.map((c) => c[0] as { field: string }).filter((e) => e.field === 'org_unit.visibility')
  const create = (fields: Record<string, string>) => actions.default(actionEvent({ name: 'StuRa', kind: 'council', ...fields }))

  it('is in the audit log with what the new committee holds', async () => {
    mockProvision.mockResolvedValue({ overall: 'ok', subsystems: [] })
    mockCreateOrgUnit.mockResolvedValue({ id: 'ou-c', name: 'StuRa', visibility: 'all_members' })
    await expect(create({ visibility: 'all_members' })).rejects.toMatchObject({ status: 303 })
    expect(ofVisibility()).toEqual([expect.objectContaining({ oldValue: null, newValue: 'ou-c:all_members:ok' })])
  })

  it('an entry that cannot be written does not turn the creation into an error', async () => {
    mockProvision.mockResolvedValue({ overall: 'ok', subsystems: [] })
    mockCreateOrgUnit.mockResolvedValue({ id: 'ou-c', name: 'StuRa', visibility: 'all_members' })
    mockWriteAuditEntry.mockImplementation(async (e: { field: string }) => {
      if (e.field === 'org_unit.visibility') throw new Error('down')
    })
    await expect(create({ visibility: 'all_members' })).rejects.toMatchObject({ status: 303 })
    expect(ofVisibility()).toHaveLength(1)
  })
})
