// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

// An adapter may finish what it can and report one step it could not carry out (a renamed unit's folder that
// Nextcloud refuses to rename). The pass goes on: the members are still reconciled, and the resource stays
// due (marked failed, with the ledger's backoff) so the step is tried again. It used to throw, which skipped
// the member sync of the unit for as long as the rename was refused.
const h = vi.hoisted(() => ({
  marks: [] as string[],
  reconciled: [] as Array<[string, string[]]>,
}))

vi.mock('../../db', () => ({ getDb: vi.fn() }))
vi.mock('../../config', () => ({ readConfig: () => ({ modules: undefined }) }))
vi.mock('../../keycloak-admin', () => ({ getKeycloakAdminClientForCurrentTenant: vi.fn() }))
vi.mock('$lib/server/modules/runtime-registry', () => ({ buildModuleProvisioningSubsystems: vi.fn(() => ({})) }))
vi.mock('./member-ops', () => ({ enqueueMemberRemoveOps: vi.fn() }))
vi.mock('./subsystems/keycloak', () => ({ createKeycloakSubsystem: vi.fn() }))
// the roster source, asked for the people of the files folder
vi.mock('../../rollout', () => ({ getRollout: vi.fn(async () => 'app') }))
vi.mock('../org-units-db', () => ({
  getOrgUnit: vi.fn(async () => ({ id: 'u1', name: 'Vorstand', parent_id: null, wants_matrix_room: false, wants_nextcloud_folder: true })),
  listOrgUnitMembers: vi.fn(async () => [{ user_keycloak_id: 'm1' }, { user_keycloak_id: 'm2' }]),
  updateOrgUnit: vi.fn(), addOrgUnitMember: vi.fn(), removeOrgUnitMember: vi.fn(), getOrgUnitIdsForUser: vi.fn(), setSubsystemWanted: vi.fn(),
}))
vi.mock('./ledger', () => ({
  ensureResourceRow: vi.fn(async () => undefined),
  enqueueResources: vi.fn(), getResources: vi.fn(), detachResource: vi.fn(), requestResync: vi.fn(), postponeResource: vi.fn(),
  claimResourceExternalId: vi.fn(async () => true),
  getResource: vi.fn(async (_u: string, sub: string) => ({ status: 'pending', external_id: sub === 'nextcloud' ? '7:ou-k-u1' : 'kc1' })),
  getResourceMark: vi.fn(async () => null),
  markResourceOk: vi.fn(async (_u: string, sub: string) => { h.marks.push(`ok:${sub}`) }),
  markResourceOkIfUnchanged: vi.fn(async () => true),
  markResourceFailed: vi.fn(async (_u: string, sub: string, msg: string) => { h.marks.push(`failed:${sub}:${msg}`) }),
  recordResourceExternalId: vi.fn(async (_u: string, sub: string, id: string) => { h.marks.push(`record:${sub}:${id}`) }),
}))

import { provisionOrgUnit } from './orchestrator'
import type { Adapters, ProvisioningSubsystem } from './types'

function adapter(name: ProvisioningSubsystem['name'], ensure: ProvisioningSubsystem['ensureResource']): ProvisioningSubsystem {
  return {
    name,
    ensureResource: ensure,
    async removeResource() {}, async addMember() {}, async removeMember() {},
    async reconcileMembers(externalId, ids) { h.reconciled.push([`${name}:${externalId}`, [...ids]]) },
  }
}

const kc = adapter('keycloak', async () => ({ externalId: 'kc1' }))
const matrix = adapter('matrix', async () => ({ externalId: '!r:s' }))
const adapters = (nextcloud: ProvisioningSubsystem): Adapters => ({ keycloak: kc, matrix, nextcloud })

beforeEach(() => {
  h.marks = []
  h.reconciled = []
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

describe('a step an adapter could not finish', () => {
  it('does not stop the member sync of the unit, and leaves the resource due with the id the adapter returned', async () => {
    const nc = adapter('nextcloud', async () => ({ externalId: '7:ou-k-u1', unfinished: 'the folder could not be renamed (status 412)' }))
    const report = await provisionOrgUnit('u1', adapters(nc))
    expect(h.reconciled).toContainEqual(['nextcloud:7:ou-k-u1', ['m1', 'm2']])
    expect(h.marks).toContain('record:nextcloud:7:ou-k-u1')
    expect(h.marks.some((m) => m.startsWith('failed:nextcloud:') && m.includes('could not be renamed'))).toBe(true)
    expect(h.marks).not.toContain('ok:nextcloud')
    const result = report.subsystems.find((s) => s.subsystem === 'nextcloud')
    expect(result).toMatchObject({ status: 'ok', willRetry: true })
  })

  it('is logged with the unit id and the reason, once', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const nc = adapter('nextcloud', async () => ({ externalId: '7:ou-k-u1', unfinished: 'the folder could not be renamed (status 412)' }))
    await provisionOrgUnit('u1', adapters(nc))
    const lines = log.mock.calls.filter((c) => JSON.stringify(c).includes('u1'))
    expect(lines).toHaveLength(1)
    expect(JSON.stringify(lines[0])).toContain('could not be renamed')
  })

  it('a step that finishes marks the resource ok as before', async () => {
    const nc = adapter('nextcloud', async () => ({ externalId: '7:ou-k-u1' }))
    const report = await provisionOrgUnit('u1', adapters(nc))
    expect(h.marks).toContain('ok:nextcloud')
    expect(h.reconciled).toContainEqual(['nextcloud:7:ou-k-u1', ['m1', 'm2']])
    expect(report.subsystems.find((s) => s.subsystem === 'nextcloud')).toMatchObject({ status: 'ok', willRetry: false })
  })

  it('the row it leaves is marked as unfinished, so the single-member add of the unit still reaches the resource', async () => {
    const { addMember } = await import('./orchestrator')
    const ledger = await import('./ledger')
    const added: string[] = []
    const nc = adapter('nextcloud', async () => ({ externalId: '7:ou-k-u1' }))
    nc.addMember = async (externalId, userId) => { added.push(`${externalId}|${userId}`) }
    // what a pass that leaves a step unfinished writes into the ledger row: the failure text carries the marker
    const unfinishing = adapter('nextcloud', async () => ({ externalId: '7:ou-k-u1', unfinished: 'the folder could not be renamed' }))
    await provisionOrgUnit('u1', adapters(unfinishing))
    const written = h.marks.find((m) => m.startsWith('failed:nextcloud:')) ?? ''
    const lastError = written.slice('failed:nextcloud:'.length)
    vi.mocked(ledger.getResources).mockResolvedValue([
      { subsystem: 'keycloak', external_id: 'kc1', status: 'ok', last_error: null },
      { subsystem: 'nextcloud', external_id: '7:ou-k-u1', status: 'failed', last_error: lastError },
    ] as never)
    await addMember('u1', 'm9', 'member' as never, null, null, adapters(nc))
    expect(added).toEqual(['7:ou-k-u1|m9'])
  })

  it('a resource that failed for any other reason is still skipped by the single-member add, as before', async () => {
    const { addMember } = await import('./orchestrator')
    const ledger = await import('./ledger')
    const added: string[] = []
    const nc = adapter('nextcloud', async () => ({ externalId: '7:ou-k-u1' }))
    nc.addMember = async (externalId, userId) => { added.push(`${externalId}|${userId}`) }
    vi.mocked(ledger.getResources).mockResolvedValue([
      { subsystem: 'keycloak', external_id: 'kc1', status: 'ok', last_error: null },
      { subsystem: 'nextcloud', external_id: '7:ou-k-u1', status: 'failed', last_error: 'member sync: boom' },
    ] as never)
    await addMember('u1', 'm9', 'member' as never, null, null, adapters(nc))
    expect(added).toEqual([])
  })

  it('raw upstream text that happens to start like the unfinished marker is never read as one', async () => {
    const { addMember } = await import('./orchestrator')
    const ledger = await import('./ledger')
    const added: string[] = []
    const nc = adapter('nextcloud', async () => { throw new Error('unfinished: the folder could not be renamed') })
    nc.addMember = async (externalId, userId) => { added.push(`${externalId}|${userId}`) }
    await provisionOrgUnit('u1', adapters(nc))
    const written = h.marks.find((m) => m.startsWith('failed:nextcloud:')) ?? ''
    const lastError = written.slice('failed:nextcloud:'.length)
    // every failure text is led by its step: the raw upstream text can never be the first characters of the row
    expect(lastError.startsWith('unfinished: ')).toBe(false)
    expect(lastError).toMatch(/^ensure: /)
    vi.mocked(ledger.getResources).mockResolvedValue([
      { subsystem: 'keycloak', external_id: 'kc1', status: 'ok', last_error: null },
      { subsystem: 'nextcloud', external_id: '7:ou-k-u1', status: 'failed', last_error: lastError },
    ] as never)
    await addMember('u1', 'm9', 'member' as never, null, null, adapters(nc))
    expect(added).toEqual([])
  })

  it('an adapter that throws is still a failed pass without a member sync, as before', async () => {
    const nc = adapter('nextcloud', async () => { throw new Error('folder creation refused') })
    const report = await provisionOrgUnit('u1', adapters(nc))
    expect(h.reconciled.some(([k]) => k.startsWith('nextcloud'))).toBe(false)
    expect(report.subsystems.find((s) => s.subsystem === 'nextcloud')).toMatchObject({ status: 'failed', willRetry: true })
  })
})
