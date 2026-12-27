// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

// A system that answers 429 says when it takes the call again. The row then waits for that time: no failed attempt
// is counted, so no backoff grows and the row does not run towards the point where the worker gives it up.
const h = vi.hoisted(() => ({
  failed: [] as string[],
  deferred: [] as Array<[string, string, number]>,
  reconciled: [] as string[],
}))

vi.mock('../../db', () => ({ getDb: vi.fn() }))
vi.mock('../../config', () => ({ readConfig: () => ({ modules: undefined }) }))
vi.mock('../../keycloak-admin', () => ({ getKeycloakAdminClientForCurrentTenant: vi.fn() }))
vi.mock('$lib/server/modules/runtime-registry', () => ({ buildModuleProvisioningSubsystems: vi.fn(() => ({})) }))
vi.mock('./member-ops', () => ({ enqueueMemberRemoveOps: vi.fn() }))
vi.mock('./subsystems/keycloak', () => ({ createKeycloakSubsystem: vi.fn() }))
vi.mock('../../rollout', () => ({ getRollout: vi.fn(async () => 'app') }))
vi.mock('../org-units-db', () => ({
  getOrgUnit: vi.fn(async () => ({ id: 'u1', name: 'Vorstand', parent_id: null, wants_matrix_room: true, wants_nextcloud_folder: false })),
  listOrgUnitMembers: vi.fn(async () => [{ user_keycloak_id: 'm1' }]),
  updateOrgUnit: vi.fn(), addOrgUnitMember: vi.fn(), removeOrgUnitMember: vi.fn(), getOrgUnitIdsForUser: vi.fn(), setSubsystemWanted: vi.fn(),
}))
vi.mock('./ledger', () => ({
  ensureResourceRow: vi.fn(async () => undefined),
  enqueueResources: vi.fn(), getResources: vi.fn(), detachResource: vi.fn(), requestResync: vi.fn(), postponeResource: vi.fn(),
  claimResourceExternalId: vi.fn(async () => true),
  getResource: vi.fn(async (_u: string, sub: string) => (sub === 'keycloak' ? { status: 'ok', external_id: 'kc1' } : { status: 'pending', external_id: null })),
  getResourceMark: vi.fn(async () => null),
  markResourceOk: vi.fn(async () => undefined),
  markResourceOkIfUnchanged: vi.fn(async () => true),
  markResourceFailed: vi.fn(async (_u: string, sub: string, msg: string) => { h.failed.push(`${sub}:${msg}`) }),
  deferResource: vi.fn(async (u: string, sub: string, ms: number) => { h.deferred.push([u, sub, ms]) }),
  recordResourceExternalId: vi.fn(),
}))

import { provisionOrgUnit } from './orchestrator'
import type { Adapters, ProvisioningSubsystem } from './types'

function adapter(name: ProvisioningSubsystem['name'], ensure: ProvisioningSubsystem['ensureResource']): ProvisioningSubsystem {
  return {
    name,
    ensureResource: ensure,
    async removeResource() {}, async addMember() {}, async removeMember() {},
    async reconcileMembers() { h.reconciled.push(name) },
  }
}

const refusing = (err: Error): Adapters => ({
  keycloak: adapter('keycloak', async () => ({ externalId: 'kc1' })),
  matrix: adapter('matrix', async () => { throw err }),
  nextcloud: adapter('nextcloud', async () => ({ externalId: 'nc1' })),
})

const TOO_MANY = 'Matrix POST /_matrix/client/v3/createRoom → 429: Too Many Requests'

beforeEach(() => {
  h.failed = []
  h.deferred = []
  h.reconciled = []
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})

describe('a call the other system asks to make again later', () => {
  it('keeps the row for that time and counts no failed attempt', async () => {
    const report = await provisionOrgUnit('u1', refusing(Object.assign(new Error(TOO_MANY), { retryAfterMs: 58_000 })))
    expect(h.deferred).toEqual([['u1', 'matrix', 58_000]])
    expect(h.failed).toEqual([])
    // the caller is told that nothing was made yet, and no member is added to what is not there
    expect(report.subsystems.find((s) => s.subsystem === 'matrix')).toMatchObject({ status: 'failed', error: TOO_MANY, willRetry: true })
    expect(h.reconciled).toEqual(['keycloak'])
  })

  it.each([
    ['names no time', {}],
    ['names a time that is no number', { retryAfterMs: Number.NaN }],
  ])('a failure that %s is counted as before', async (_what, extra) => {
    await provisionOrgUnit('u1', refusing(Object.assign(new Error(TOO_MANY), extra)))
    expect(h.deferred).toEqual([])
    expect(h.failed).toEqual([`matrix:ensure: ${TOO_MANY}`])
  })
})
