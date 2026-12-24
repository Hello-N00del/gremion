// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

// Removing a unit: a resource another unit's row holds too is not deleted. The ledger's SQL is covered by
// ledger.integration.test.ts.
const h = vi.hoisted(() => ({
  others: {} as Record<string, Array<{ org_unit_id: string; external_id: string }>>,
  members: {} as Record<string, string[]>,
  /** unit -> people an office alone places there */
  offices: {} as Record<string, string[]>,
  placedFails: null as string | null,
  membersFail: null as string | null,
  removeFails: {} as Record<string, Error>,
  done: [] as string[],
}))

vi.mock('../../db', () => ({ getDb: vi.fn() }))
vi.mock('../../config', () => ({ readConfig: () => ({ modules: undefined }) }))
vi.mock('../../keycloak-admin', () => ({ getKeycloakAdminClientForCurrentTenant: vi.fn() }))
vi.mock('$lib/server/modules/runtime-registry', () => ({ buildModuleProvisioningSubsystems: vi.fn(() => ({})) }))
vi.mock('./placed', () => ({
  placementOf: vi.fn(async (unitId: string, userId: string) => {
    if (h.placedFails === userId) throw new Error('the placement could not be read')
    if (h.members[unitId]?.includes(userId)) return 'member'
    return h.offices[unitId]?.includes(userId) ? 'office_or_later' : null
  }),
}))
vi.mock('./member-ops', () => ({ enqueueMemberRemoveOps: vi.fn() }))
vi.mock('./subsystems/keycloak', () => ({ createKeycloakSubsystem: vi.fn() }))
vi.mock('../org-units-db', () => ({
  getOrgUnit: vi.fn(),
  listOrgUnitMembers: vi.fn(async (unitId: string) => {
    if (h.membersFail === unitId) throw new Error('the members could not be read')
    return (h.members[unitId] ?? []).map((user_keycloak_id) => ({ user_keycloak_id }))
  }),
  updateOrgUnit: vi.fn(), addOrgUnitMember: vi.fn(), removeOrgUnitMember: vi.fn(), setSubsystemWanted: vi.fn(), isMemberOf: vi.fn(),
}))
vi.mock('./ledger', () => ({
  ensureResourceRow: vi.fn(), enqueueResources: vi.fn(), getResource: vi.fn(), getResources: vi.fn(), detachResource: vi.fn(),
  markResourceOk: vi.fn(), markResourceOkIfUnchanged: vi.fn(), getResourceMark: vi.fn(), markResourceFailed: vi.fn(),
  recordResourceExternalId: vi.fn(), requestResync: vi.fn(), claimResourceExternalId: vi.fn(), postponeResource: vi.fn(), keepResourceDue: vi.fn(),
  otherUnitResources: vi.fn(async (_unitId: string, subsystem: string) => h.others[subsystem] ?? []),
}))

import { deprovisionOrgUnit } from './orchestrator'
import type { ProvisioningResource } from './ledger'
import type { Adapters, ProvisioningSubsystem, Subsystem } from './types'

function fake(name: Subsystem): ProvisioningSubsystem {
  return {
    name,
    async ensureResource() { return { externalId: 'unused' } },
    async removeResource(externalId) { h.done.push(`delete:${name}:${externalId}`) },
    async removeMember(externalId, userId) {
      if (h.removeFails[userId]) throw h.removeFails[userId]
      h.done.push(`out:${name}:${externalId}:${userId}`)
    },
    async addMember() {}, async reconcileMembers() {},
  }
}
/** As the Nextcloud adapter: the id is `<folder>:<the unit's own group>`. */
const adapters: Adapters = {
  keycloak: fake('keycloak'),
  matrix: fake('matrix'),
  nextcloud: { ...fake('nextcloud'), resourceKey: (externalId) => externalId.split(':')[0]! },
}
const held = (rows: Partial<Record<Subsystem, string>>) =>
  Object.entries(rows).map(([subsystem, external_id]) => ({ subsystem, external_id })) as unknown as ProvisioningResource[]

beforeEach(() => {
  h.others = {}
  h.members = {}
  h.offices = {}
  h.placedFails = null
  h.membersFail = null
  h.removeFails = {}
  h.done = []
})

describe('removing a unit whose resource another unit holds too', () => {
  it('deletes nothing shared, takes out who is not a member of the other unit, and says so without naming people', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    h.others = { keycloak: [{ org_unit_id: 'u2', external_id: 'kc-a' }], matrix: [{ org_unit_id: 'u2', external_id: '!a' }] }
    h.members = { u1: ['person-one', 'person-both'], u2: ['person-both', 'person-two'] }
    const report = await deprovisionOrgUnit('u1', adapters, held({ keycloak: 'kc-a', matrix: '!a' }))
    expect(h.done).toEqual(['out:matrix:!a:person-one', 'out:keycloak:kc-a:person-one'])
    expect(report.subsystems).toEqual([
      { subsystem: 'matrix', status: 'ok', willRetry: false, kept: true },
      { subsystem: 'keycloak', status: 'ok', willRetry: false, kept: true },
    ])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('u2'))
    expect(JSON.stringify([report, warn.mock.calls])).not.toContain('person-')
    warn.mockRestore()
  })

  it('a resource only this unit holds is deleted as before', async () => {
    h.others = { keycloak: [{ org_unit_id: 'u2', external_id: 'kc-b' }] }
    const report = await deprovisionOrgUnit('u1', adapters, held({ keycloak: 'kc-a', nextcloud: '5:ou-u1' }))
    expect(h.done).toEqual(['delete:nextcloud:5:ou-u1', 'delete:keycloak:kc-a'])
    expect(report.subsystems.map((s) => s.kept)).toEqual([undefined, undefined])
  })

  it("a folder two units record is kept, and everybody of this unit leaves this unit's own group", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    h.others = { nextcloud: [{ org_unit_id: 'u2', external_id: '5:ou-u2' }, { org_unit_id: 'u3', external_id: '50:ou-u3' }] }
    h.members = { u1: ['person-one', 'person-both'], u2: ['person-both'] }
    await deprovisionOrgUnit('u1', adapters, held({ nextcloud: '5:ou-u1' }))
    expect(h.done).toEqual(['out:nextcloud:5:ou-u1:person-one', 'out:nextcloud:5:ou-u1:person-both'])
    warn.mockRestore()
  })

  it('takes out the people the caller names too, whom the member list no longer has', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    h.others = { matrix: [{ org_unit_id: 'u2', external_id: '!a' }] }
    h.members = { u2: ['person-both'] }
    await deprovisionOrgUnit('u1', adapters, held({ matrix: '!a' }), { ended: ['person-gone', 'person-both'] })
    expect(h.done).toEqual(['out:matrix:!a:person-gone'])
    warn.mockRestore()
  })

  it('leaves in who holds only an office of the other unit', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    h.others = { matrix: [{ org_unit_id: 'u2', external_id: '!a' }] }
    h.members = { u1: ['person-one', 'person-office'] }
    h.offices = { u2: ['person-office'] }
    await deprovisionOrgUnit('u1', adapters, held({ matrix: '!a' }))
    expect(h.done).toEqual(['out:matrix:!a:person-one'])
    warn.mockRestore()
  })

  it('takes nobody out while the placement in the other unit cannot be read', async () => {
    h.others = { matrix: [{ org_unit_id: 'u2', external_id: '!a' }] }
    h.members = { u1: ['person-one', 'person-two'] }
    h.placedFails = 'person-two'
    const report = await deprovisionOrgUnit('u1', adapters, held({ matrix: '!a' }))
    expect(h.done).toEqual([])
    expect(report.subsystems).toEqual([{ subsystem: 'matrix', status: 'failed', error: 'the placement could not be read', willRetry: false }])
  })

  it.each(['u1', 'u2'])('fails the subsystem, and deletes nothing, while the members of %s cannot be read', async (unitId) => {
    h.others = { matrix: [{ org_unit_id: 'u2', external_id: '!a' }] }
    h.members = { u1: ['person-one'] }
    h.membersFail = unitId
    const report = await deprovisionOrgUnit('u1', adapters, held({ matrix: '!a' }))
    expect(h.done).toEqual([])
    expect(report.subsystems).toEqual([{ subsystem: 'matrix', status: 'failed', error: 'the members could not be read', willRetry: false }])
  })

  it('passes over a person whose account is gone and takes out the others', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    h.others = { matrix: [{ org_unit_id: 'u2', external_id: '!a' }] }
    h.members = { u1: ['person-gone', 'person-one'] }
    // what the chat adapter throws for a person the realm no longer has
    h.removeFails = { 'person-gone': new Error('User not found') }
    const report = await deprovisionOrgUnit('u1', adapters, held({ matrix: '!a' }))
    expect(h.done).toEqual(['out:matrix:!a:person-one'])
    expect(report.subsystems).toEqual([{ subsystem: 'matrix', status: 'ok', willRetry: false, kept: true }])
    expect(JSON.stringify(warn.mock.calls)).not.toContain('person-')
    warn.mockRestore()
  })

  it('fails the subsystem when a removal fails for another reason', async () => {
    h.others = { matrix: [{ org_unit_id: 'u2', external_id: '!a' }] }
    h.members = { u1: ['person-one', 'person-two'] }
    h.removeFails = { 'person-one': Object.assign(new Error('service unavailable'), { status: 503 }) }
    const report = await deprovisionOrgUnit('u1', adapters, held({ matrix: '!a' }))
    expect(h.done).toEqual([])
    expect(report.subsystems).toEqual([{ subsystem: 'matrix', status: 'failed', error: 'service unavailable', willRetry: false }])
  })

  it('says kept too where the adapter keeps a resource that only this unit holds', async () => {
    const keeps: Adapters = { ...adapters, keycloak: { ...fake('keycloak'), async removeResource() { return { kept: true as const } } } }
    const report = await deprovisionOrgUnit('u1', keeps, held({ keycloak: 'kc-platform', matrix: '!a' }))
    expect(report.subsystems).toEqual([
      { subsystem: 'matrix', status: 'ok', willRetry: false },
      { subsystem: 'keycloak', status: 'ok', willRetry: false, kept: true },
    ])
  })
})
