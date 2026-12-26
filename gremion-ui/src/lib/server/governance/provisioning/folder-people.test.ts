// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

// The files folder takes more people than the sign-in group and the chat room take from the member sync of a pass: a
// placement lets a person in at once, whatever its start date, and nothing acts on the start day. A folder made or taken
// up later has to hold them too. The kernel-mode queries themselves run against a database in
// orchestrator-attach.integration.test.ts.
const h = vi.hoisted(() => ({
  source: 'app' as 'app' | 'kernel',
  open: [] as string[],
  holders: [] as string[],
  reconciled: [] as Array<[string, string[]]>,
  peopleForFolder: undefined as unknown,
  /** the kernel model has a unit for the app's unit */
  inKernelModel: true,
}))

vi.mock('../../db', () => ({ getDb: vi.fn() }))
vi.mock('../../config', () => ({ readConfig: () => ({ modules: undefined }) }))
vi.mock('../../keycloak-admin', () => ({ getKeycloakAdminClientForCurrentTenant: vi.fn() }))
vi.mock('$lib/server/modules/runtime-registry', () => ({ buildModuleProvisioningSubsystems: vi.fn(() => ({})) }))
vi.mock('./member-ops', () => ({ enqueueMemberRemoveOps: vi.fn() }))
vi.mock('./subsystems/keycloak', () => ({ createKeycloakSubsystem: vi.fn() }))
vi.mock('../../rollout', () => ({ getRollout: vi.fn(async () => h.source) }))
vi.mock('../../roster/ids', () => ({ unitIdFor: vi.fn(async () => (h.inKernelModel ? { bodyId: 'b', orgUnitId: 'k' } : null)), personIdOf: vi.fn() }))
vi.mock('../../roster/kernel-read', () => ({ kernelRead: vi.fn(async () => [...h.open]) }))
vi.mock('../../roster/read', () => ({
  kernelRosterFacts: vi.fn(async () => ({ voting: [], nonVoting: [], members: [], holders: h.holders.map((userId) => ({ userId })) })),
  kernelOrgUnitIdsWithOfficesForUser: vi.fn(), kernelAllOrgUnitIdsForUser: vi.fn(),
}))
vi.mock('../org-units-db', () => ({
  getOrgUnit: vi.fn(async () => ({ id: 'u1', name: 'Vorstand', parent_id: null, wants_matrix_room: true, wants_nextcloud_folder: true })),
  listOrgUnitMembers: vi.fn(async () => [{ user_keycloak_id: 'live' }]),
  updateOrgUnit: vi.fn(), addOrgUnitMember: vi.fn(), removeOrgUnitMember: vi.fn(), setSubsystemWanted: vi.fn(), isMemberOf: vi.fn(),
}))
vi.mock('./ledger', () => ({
  ensureResourceRow: vi.fn(async () => undefined),
  enqueueResources: vi.fn(), getResources: vi.fn(), detachResource: vi.fn(), requestResync: vi.fn(), postponeResource: vi.fn(),
  claimResourceExternalId: vi.fn(async () => true),
  getResource: vi.fn(async (_u: string, sub: string) => ({ status: 'pending', external_id: `${sub}-1` })),
  getResourceMark: vi.fn(async () => null),
  markResourceOk: vi.fn(), markResourceOkIfUnchanged: vi.fn(async () => true), markResourceFailed: vi.fn(), recordResourceExternalId: vi.fn(),
}))

import { provisionOrgUnit } from './orchestrator'
import { getOrgUnit } from '../org-units-db'
import { folderPeople } from './placed'
import type { Adapters, ProvisioningSubsystem } from './types'

function adapter(name: ProvisioningSubsystem['name']): ProvisioningSubsystem {
  return {
    name,
    async ensureResource(_unit, ctx) {
      if (name === 'nextcloud') h.peopleForFolder = await ctx.unitPeople!()
      return { externalId: `${name}-1` }
    },
    async removeResource() {}, async addMember() {}, async removeMember() {},
    async reconcileMembers(_externalId, ids) { h.reconciled.push([name, [...ids]]) },
  }
}
const adapters = (): Adapters => ({ keycloak: adapter('keycloak'), matrix: adapter('matrix'), nextcloud: adapter('nextcloud') })

beforeEach(() => {
  h.source = 'app'
  h.open = []
  h.holders = []
  h.reconciled = []
  h.peopleForFolder = undefined
  h.inKernelModel = true
})

describe('who the files folder of a unit is for', () => {
  it('kernel roster: every membership that has not ended is let in; an office alone only lets a person stay', async () => {
    h.source = 'kernel'
    h.open = ['live', 'later']
    h.holders = ['live', 'office-only']
    expect(await folderPeople('u1')).toEqual({ add: ['live', 'later'], keep: ['live', 'later', 'office-only'] })
  })

  it('app roster: the roster rows, for both', async () => {
    expect(await folderPeople('u1')).toEqual({ add: ['live'], keep: ['live'] })
  })

  it('a unit the roster does not know is an error, not a folder for nobody', async () => {
    vi.mocked(getOrgUnit).mockResolvedValueOnce(null)
    await expect(folderPeople('u1')).rejects.toThrow('the roster does not know the unit')
    h.source = 'kernel'
    h.inKernelModel = false
    await expect(folderPeople('u1')).rejects.toThrow('the roster does not know the unit')
  })

  it('a pass gives these people to the folder, and the other systems the live members as before', async () => {
    h.source = 'kernel'
    h.open = ['live', 'later']
    h.holders = ['office-only']
    await provisionOrgUnit('u1', adapters())
    expect(h.reconciled).toEqual([['keycloak', ['live']], ['matrix', ['live']], ['nextcloud', ['live', 'later']]])
    expect(h.peopleForFolder).toEqual({ add: ['live', 'later'], keep: ['live', 'later', 'office-only'] })
  })
})
