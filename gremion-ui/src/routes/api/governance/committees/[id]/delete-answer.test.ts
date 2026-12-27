// @vitest-environment node
// The answer of a unit delete names the services whose resource was not deleted, in both roster modes. The database
// and the teardown are doubles here; what the teardown keeps is covered beside the orchestrator.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Role } from '$lib/auth/types'

const h = vi.hoisted(() => ({ source: 'app' as 'app' | 'kernel', report: vi.fn(), kernelDelete: vi.fn() }))

vi.mock('$lib/rights/check', () => ({ checkRight: async () => true }))
vi.mock('$lib/server/db', () => ({ getDb: () => ({ begin: async (fn: (tx: unknown) => unknown) => fn(async () => [{ id: 'unit' }]) }) }))
vi.mock('$lib/server/governance/org-units-db', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  getOrgUnit: async () => ({ id: 'unit', name: 'Referat' }),
  deleteOrgUnit: async () => {},
  deleteBoardsAfterCommit: async () => {},
}))
vi.mock('$lib/server/governance/org-unit-dependents', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  askModulesAboutOrgUnit: async () => ({ boards: 0, events: 0, finance: 0 }),
  getOrgUnitDependents: async () => ({}),
  describeOrgUnitDependents: () => null,
}))
vi.mock('$lib/server/governance/committee-route', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  rosterSource: async () => h.source,
  recordAudit: async () => {},
}))
vi.mock('$lib/server/governance/provisioning/orchestrator', () => ({ deprovisionOrgUnit: h.report, updateOrgUnitProvisioned: vi.fn() }))
vi.mock('$lib/server/governance/committee-delete', () => ({ deleteCommitteeInKernel: h.kernelDelete }))

import { DELETE } from './+server'

const ADMIN = { id: 'admin', roles: [Role.CouncilAdmin] }
const signedInAgo = (seconds: number) => Math.floor(Date.now() / 1000) - seconds
const remove = async (age = 5) => {
  const res = await DELETE({ params: { id: '3f0c9c1e-6a53-4f6e-9a3b-2f4a1c7d8e90' }, locals: { user: { ...ADMIN, signInAt: signedInAgo(age) }, auth: async () => ({ user: ADMIN }) } } as never)
  return { status: res.status, body: (await res.json()) as { success: boolean; data: unknown; code?: string } }
}
/** What each mode's teardown answers when it kept these subsystems. */
const teardownKeeps = (kept: string[]) => {
  h.report.mockResolvedValue({ subsystems: ['matrix', 'keycloak'].map((subsystem) => ({ subsystem, status: 'ok', ...(kept.includes(subsystem) ? { kept: true } : {}) })) })
  h.kernelDelete.mockImplementation(async (_id: string, _modules: unknown, into: string[]) => {
    into.push(...kept)
    return null
  })
}

beforeEach(() => {
  h.report.mockReset()
  h.kernelDelete.mockReset()
})

describe.each(['app', 'kernel'] as const)('the answer of a unit delete (%s mode)', (source) => {
  beforeEach(() => {
    h.source = source
  })

  it('names the services whose resource was kept', async () => {
    teardownKeeps(['matrix'])
    expect(await remove()).toMatchObject({ status: 200, body: { success: true, data: { kept: ['matrix'] } } })
  })

  it('has no data where everything was deleted', async () => {
    teardownKeeps([])
    expect(await remove()).toMatchObject({ status: 200, body: { success: true, data: null } })
  })
})

describe.each(['app', 'kernel'] as const)('a unit delete asks for a recent sign-in (%s mode)', (source) => {
  beforeEach(() => {
    h.source = source
    teardownKeeps([])
  })

  it('an old sign-in answers 403 SIGN_IN_AGAIN and deletes nothing', async () => {
    expect(await remove(900)).toMatchObject({ status: 403, body: { code: 'SIGN_IN_AGAIN' } })
    expect(h.report).not.toHaveBeenCalled()
    expect(h.kernelDelete).not.toHaveBeenCalled()
  })

  it('a recent sign-in deletes the unit', async () => {
    expect((await remove(5)).status).toBe(200)
    expect(source === 'kernel' ? h.kernelDelete : h.report).toHaveBeenCalledTimes(1)
  })
})
