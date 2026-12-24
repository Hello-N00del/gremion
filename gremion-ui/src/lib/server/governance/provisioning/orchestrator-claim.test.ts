// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

// A resource a row does not hold yet is taken only through the ledger's claim, which answers no while another
// unit's row of the same subsystem holds it. The claim's own SQL is covered by ledger.integration.test.ts.
const h = vi.hoisted(() => ({
  rowId: null as string | null,
  held: [] as string[],
  claimed: [] as string[],
  writes: [] as string[],
  reconciled: [] as string[],
}))

vi.mock('../../db', () => ({ getDb: vi.fn() }))
vi.mock('../../config', () => ({ readConfig: () => ({ modules: undefined }) }))
vi.mock('../../keycloak-admin', () => ({ getKeycloakAdminClientForCurrentTenant: vi.fn() }))
vi.mock('$lib/server/modules/runtime-registry', () => ({ buildModuleProvisioningSubsystems: vi.fn(() => ({})) }))
vi.mock('./member-ops', () => ({ enqueueMemberRemoveOps: vi.fn() }))
vi.mock('./subsystems/keycloak', () => ({ createKeycloakSubsystem: vi.fn() }))
vi.mock('../org-units-db', () => ({
  getOrgUnit: vi.fn(async () => ({ id: 'u2', name: 'Vorstand', parent_id: null, wants_matrix_room: false, wants_nextcloud_folder: false })),
  listOrgUnitMembers: vi.fn(async () => [{ user_keycloak_id: 'm1' }]),
  updateOrgUnit: vi.fn(), addOrgUnitMember: vi.fn(), removeOrgUnitMember: vi.fn(), setSubsystemWanted: vi.fn(), isMemberOf: vi.fn(),
}))
vi.mock('./ledger', () => ({
  ensureResourceRow: vi.fn(async () => undefined),
  enqueueResources: vi.fn(), getResources: vi.fn(), detachResource: vi.fn(), requestResync: vi.fn(), postponeResource: vi.fn(),
  keepResourceDue: vi.fn(),
  getResource: vi.fn(async () => ({ status: 'pending', external_id: h.rowId })),
  getResourceMark: vi.fn(async () => null),
  claimResourceExternalId: vi.fn(async (unitId: string, sub: string, id: string) => {
    h.claimed.push(`${unitId}:${sub}:${id}`)
    return !h.held.includes(id)
  }),
  markResourceOk: vi.fn(async (_u: string, sub: string, id: string) => {
    h.rowId = id
    h.writes.push(`ok:${sub}:${id}`)
  }),
  markResourceOkIfUnchanged: vi.fn(async () => true),
  markResourceFailed: vi.fn(async (_u: string, sub: string, msg: string) => { h.writes.push(`failed:${sub}:${msg}`) }),
  recordResourceExternalId: vi.fn(async (_u: string, sub: string, id: string) => { h.writes.push(`record:${sub}:${id}`) }),
}))

import { provisionOrgUnit } from './orchestrator'
import type { Adapters, ProvisioningSubsystem } from './types'

function adapters(ensure: ProvisioningSubsystem['ensureResource']): Adapters {
  const keycloak: ProvisioningSubsystem = {
    name: 'keycloak',
    ensureResource: ensure,
    async removeResource() {}, async addMember() {}, async removeMember() {},
    async reconcileMembers(externalId) { h.reconciled.push(externalId) },
  }
  return { keycloak, matrix: keycloak, nextcloud: keycloak }
}

beforeEach(() => {
  h.rowId = null
  h.held = []
  h.claimed = []
  h.writes = []
  h.reconciled = []
})

describe('a resource another unit holds', () => {
  it('is not taken: the row fails with a neutral text, keeps no id and gets no member', async () => {
    h.held = ['kc-a']
    const report = await provisionOrgUnit('u2', adapters(async () => ({ externalId: 'kc-a' })))
    expect(report.overall).toBe('failed')
    expect(h.writes).toEqual(['failed:keycloak:ensure: the resource found belongs to another unit'])
    expect(h.reconciled).toEqual([])
  })

  it('is not taken either by an adapter that could not finish a step', async () => {
    h.held = ['kc-a']
    const report = await provisionOrgUnit('u2', adapters(async () => ({ externalId: 'kc-a', unfinished: 'one step is left' })))
    expect(report.overall).toBe('failed')
    expect(h.writes).toEqual(['failed:keycloak:ensure: the resource found belongs to another unit'])
    expect(h.reconciled).toEqual([])
  })

  it('the adapter can ask for the claim of this unit and subsystem before it settles on a resource', async () => {
    h.held = ['kc-a']
    const report = await provisionOrgUnit('u2', adapters(async (_unit, ctx) => ({
      externalId: (await ctx.claimExternalId!('kc-a')) ? 'kc-a' : 'kc-own',
    })))
    expect(report.overall).toBe('ok')
    expect(h.claimed).toEqual(['u2:keycloak:kc-a', 'u2:keycloak:kc-own'])
    expect(h.writes).toEqual(['ok:keycloak:kc-own'])
    expect(h.reconciled).toEqual(['kc-own'])
  })

  it('an id the row holds already is not claimed again, so a unit that has its resource is left as it is', async () => {
    h.rowId = 'kc-a'
    h.held = ['kc-a']
    const report = await provisionOrgUnit('u2', adapters(async (_unit, _ctx, existing) => ({ externalId: existing! })))
    expect(report.overall).toBe('ok')
    expect(h.claimed).toEqual([])
    expect(h.writes).toEqual(['ok:keycloak:kc-a'])
  })
})
