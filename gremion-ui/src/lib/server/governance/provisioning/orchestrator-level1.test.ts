// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

// TASK-044-b: a pass of the provisioning worker creates the Matrix room and the Nextcloud folder of a unit only
// for a module that is served to the customer. With level 1 (the platform enablement) off and level 2 (the
// customer's own switch) on, nothing is created in the shared services; with level 1 on, the folder is made.
const h = vi.hoisted(() => ({ ensured: [] as string[] }))
const privateEnv = vi.hoisted(() => ({}) as Record<string, string | undefined>)

vi.mock('$env/dynamic/private', () => ({ env: privateEnv }))
vi.mock('$lib/server/tenant/context', () => ({ getTenant: () => ({ id: 'cust-1' }) }))
vi.mock('../../db', () => ({ getDb: vi.fn() }))
vi.mock('../../config', () => ({ readConfig: () => ({ modules: { messages: true, files: true } }) }))
vi.mock('../../keycloak-admin', () => ({ getKeycloakAdminClientForCurrentTenant: vi.fn() }))
vi.mock('$lib/server/modules/runtime-registry', () => ({ buildModuleProvisioningSubsystems: vi.fn(() => ({})) }))
vi.mock('./member-ops', () => ({ enqueueMemberRemoveOps: vi.fn() }))
// a rename is a roster write (the mirror columns): the lock and the writer setting are the roster fence's, not this suite's
vi.mock('../../roster/cutover-lock', () => ({ takeRosterLock: vi.fn(async () => 'app'), withRosterWriteLock: vi.fn(async (_tx: unknown, fn: (s: string) => Promise<unknown>) => fn('app')), setRosterWriter: vi.fn() }))
vi.mock('./subsystems/keycloak', () => ({ createKeycloakSubsystem: vi.fn() }))
vi.mock('../org-units-db', () => ({
  getOrgUnit: vi.fn(async () => ({ id: 'u1', name: 'Vorstand', parent_id: null, wants_matrix_room: true, wants_nextcloud_folder: true })),
  listOrgUnitMembers: vi.fn(async () => []),
  updateOrgUnit: vi.fn(), addOrgUnitMember: vi.fn(), removeOrgUnitMember: vi.fn(), getOrgUnitIdsForUser: vi.fn(), setSubsystemWanted: vi.fn(),
}))
vi.mock('./ledger', () => ({
  ensureResourceRow: vi.fn(async () => undefined),
  enqueueResources: vi.fn(), getResources: vi.fn(), detachResource: vi.fn(), requestResync: vi.fn(),
  getResource: vi.fn(async () => ({ status: 'pending', external_id: null })),
  getResourceMark: vi.fn(async () => null),
  markResourceOk: vi.fn(async () => undefined),
  markResourceOkIfUnchanged: vi.fn(async () => true),
  markResourceFailed: vi.fn(async () => undefined),
  recordResourceExternalId: vi.fn(async () => undefined),
  postponeResource: vi.fn(async () => undefined),
  claimResourceExternalId: vi.fn(async () => true),
}))

import { provisionOrgUnit, updateOrgUnitProvisioned } from './orchestrator'
import { getDb } from '../../db'
import { getOrgUnit, updateOrgUnit } from '../org-units-db'
import * as ledger from './ledger'
import { _setLevel1ReaderForTests } from '$lib/server/module-level1'
import type { Adapters, ProvisioningSubsystem } from './types'

function adapter(name: ProvisioningSubsystem['name']): ProvisioningSubsystem {
  return {
    name,
    async ensureResource() {
      h.ensured.push(name)
      return { externalId: `${name}-1` }
    },
    async removeResource() {}, async addMember() {}, async removeMember() {}, async reconcileMembers() {},
  }
}
const adapters: Adapters = { keycloak: adapter('keycloak'), matrix: adapter('matrix'), nextcloud: adapter('nextcloud') }

beforeEach(() => {
  h.ensured = []
  vi.mocked(ledger.postponeResource).mockClear()
  delete privateEnv.PLATFORM_ENABLEMENT_DATABASE_URL
  _setLevel1ReaderForTests(null)
})

function enforce(enabled: string[] | Error) {
  privateEnv.PLATFORM_ENABLEMENT_DATABASE_URL = 'postgresql://reader@db.example.org:5432/platform'
  _setLevel1ReaderForTests(async () => {
    if (enabled instanceof Error) throw enabled
    return new Set(enabled)
  })
}

describe('provisionOrgUnit and level 1', () => {
  it('level 1 off for messaging and files, level 2 on: only keycloak is ensured, the shared services are not touched', async () => {
    enforce(['calendar'])
    const report = await provisionOrgUnit('u1', adapters)
    expect(h.ensured).toEqual(['keycloak'])
    expect(report.subsystems.map((s) => `${s.subsystem}:${s.status}`)).toEqual(['keycloak:ok', 'matrix:skipped', 'nextcloud:skipped'])
  })

  it('level 1 unreadable: only keycloak (fail closed), and the shared services stay DUE: skipped with willRetry, rows untouched', async () => {
    enforce(new Error('down'))
    const report = await provisionOrgUnit('u1', adapters)
    expect(h.ensured).toEqual(['keycloak'])
    const shared = report.subsystems.filter((s) => s.subsystem !== 'keycloak')
    expect(shared.map((s) => `${s.subsystem}:${s.status}:${s.willRetry}`)).toEqual(['matrix:skipped:true', 'nextcloud:skipped:true'])
    expect(ledger.ensureResourceRow).not.toHaveBeenCalledWith('u1', 'matrix')
    expect(ledger.ensureResourceRow).not.toHaveBeenCalledWith('u1', 'nextcloud')
    expect(ledger.postponeResource).not.toHaveBeenCalled()
  })

  it('level 1 off: skipped, willRetry false, and a row that is still due is postponed, so the worker does not run the unit every minute', async () => {
    enforce(['calendar'])
    const report = await provisionOrgUnit('u1', adapters)
    expect(report.subsystems.filter((s) => s.subsystem !== 'keycloak').map((s) => s.willRetry)).toEqual([false, false])
    expect(vi.mocked(ledger.postponeResource).mock.calls).toEqual([['u1', 'matrix'], ['u1', 'nextcloud']])
  })

  it('level 1 on for files only: the folder is made, the room is not', async () => {
    enforce(['files'])
    await provisionOrgUnit('u1', adapters)
    expect(h.ensured).toEqual(['keycloak', 'nextcloud'])
  })

  it('level 1 not enforced: both are made, as before', async () => {
    await provisionOrgUnit('u1', adapters)
    expect(h.ensured).toEqual(['keycloak', 'matrix', 'nextcloud'])
    expect(ledger.postponeResource).not.toHaveBeenCalled()
  })
})

describe('updateOrgUnitProvisioned and level 1', () => {
  const before = { id: 'u1', name: 'Vorstand', parent_id: null, wants_matrix_room: true, wants_nextcloud_folder: true }
  const after = { ...before, name: 'Vorstand neu' }

  beforeEach(() => {
    vi.mocked(getDb).mockReturnValue({ begin: async (fn: (tx: unknown) => unknown) => fn({ __tx: true }) } as never)
    vi.mocked(updateOrgUnit).mockReset().mockResolvedValue(after as never)
    vi.mocked(ledger.requestResync).mockClear()
    // the first read is the unit before the rename, the pass afterwards reads the current one
    vi.mocked(getOrgUnit).mockReset().mockResolvedValueOnce(before as never).mockResolvedValue(after as never)
  })

  it('level 1 unreadable: the folder row is marked due by level 2, so the new name is carried on later instead of lost', async () => {
    enforce(new Error('down'))
    await updateOrgUnitProvisioned('u1', { name: 'Vorstand neu' }, adapters)
    expect(ledger.requestResync).toHaveBeenCalledWith({ __tx: true }, 'u1', ['nextcloud'])
    // the pass that follows makes nothing in the shared service while level 1 is unreadable
    expect(h.ensured).toEqual(['keycloak'])
  })

  it('level 1 says off: the folder row is not touched', async () => {
    enforce(['calendar'])
    await updateOrgUnitProvisioned('u1', { name: 'Vorstand neu' }, adapters)
    expect(ledger.requestResync).toHaveBeenCalledWith({ __tx: true }, 'u1', [])
  })
})
