import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Role } from '$lib/auth'

// TASK-044-b: creating a group or committee enqueues the Matrix and Nextcloud rows of the unit. While level 1 (the
// platform enablement) cannot be read, the rows are enqueued by level 2: nothing is made in the shared services
// (the provisioning pass refuses until level 1 answers), but the rows exist and stay due, so the room and the
// folder are made later. Leaving them out would lose them for good: nothing enqueues them again.
const privateEnv = vi.hoisted(() => ({}) as Record<string, string | undefined>)
const h = vi.hoisted(() => ({
  createOrgUnit: vi.fn(),
  enqueueResources: vi.fn(),
  provision: vi.fn(),
}))
// the unit project has no database: the rollout flag reads `app` (the old gate decides), can() answers nothing, the shadow log is silent
vi.mock('$lib/server/rollout', async (orig) => (await import('$lib/server/governance/testing/route-gate')).rolloutAsApp(await orig()))
vi.mock('$lib/rights/can', async () => (await import('$lib/server/governance/testing/route-gate')).canNothing())
vi.mock('$lib/rights/shadow', async (orig) => (await import('$lib/server/governance/testing/route-gate')).shadowSilent(await orig()))
vi.mock('$lib/server/audit-db', () => ({ writeAuditEntry: vi.fn(async () => undefined) }))
vi.mock('$lib/server/roster/unit-writer', async () => (await import('$lib/server/governance/testing/route-gate')).committeeWriterMock((...a: never[]) => h.createOrgUnit(...a), (() => Promise.resolve()), { __tx: true }))
vi.mock('$env/dynamic/private', () => ({ env: privateEnv }))
vi.mock('$lib/server/tenant/context', () => ({ getTenant: () => ({ id: 'cust-1' }) }))
vi.mock('$lib/server/config', () => ({ readConfig: () => ({ modules: { messages: true, files: true } }) }))
vi.mock('$lib/server/db', () => ({ getDb: () => ({ begin: async (fn: (tx: unknown) => unknown) => fn({ __tx: true }) }) }))
vi.mock('$lib/server/keycloak-admin', () => ({ getKeycloakAdminClientForCurrentTenant: vi.fn() }))
vi.mock('$lib/server/modules/runtime-registry', () => ({ buildModuleProvisioningSubsystems: vi.fn(() => ({})) }))
vi.mock('$lib/server/governance/org-units-db', () => ({
  listOrgUnits: vi.fn(),
  createOrgUnit: h.createOrgUnit,
  deleteOrgUnit: vi.fn(),
  getOrgUnit: vi.fn(),
  updateOrgUnit: vi.fn(),
  listOrgUnitMembers: vi.fn(),
  addOrgUnitMember: vi.fn(),
  removeOrgUnitMember: vi.fn(),
  getOrgUnitIdsForUser: vi.fn(),
  setSubsystemWanted: vi.fn(),
}))
vi.mock('$lib/server/governance/provisioning/ledger', () => ({ getResources: vi.fn(), enqueueResources: h.enqueueResources }))
vi.mock('$lib/server/governance/provisioning/member-ops', () => ({ enqueueMemberRemoveOps: vi.fn() }))
vi.mock('$lib/server/governance/provisioning/subsystems/keycloak', () => ({ createKeycloakSubsystem: vi.fn() }))
vi.mock('$lib/server/governance/provisioning/orchestrator', async (orig) => ({
  ...(await orig<typeof import('$lib/server/governance/provisioning/orchestrator')>()),
  provisionOrgUnit: h.provision,
  deprovisionOrgUnit: vi.fn(),
}))
vi.mock('$lib/server/governance/org-schema', async (orig) => ({
  ...(await orig<typeof import('$lib/server/governance/org-schema')>()),
  loadOrgSchema: vi.fn(async () => (await orig<typeof import('$lib/server/governance/org-schema')>()).GREMION_ORG_SCHEMA),
}))

import { POST } from './+server'
import { _setLevel1ReaderForTests } from '$lib/server/module-level1'

const SRC = join(import.meta.dirname, '..', '..', '..')

function postEvent() {
  return {
    locals: {
      auth: async () => ({ user: { id: 'u-admin', roles: [Role.CouncilAdmin], groups: [], email: 'a@example.org', name: 'Admin' } }),
    },
    request: new Request('http://localhost/api/groups', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'AG Beispiel' }),
    }),
  } as never
}

function enforce(read: () => Promise<ReadonlySet<string>>) {
  privateEnv.PLATFORM_ENABLEMENT_DATABASE_URL = 'postgresql://reader@db.example.org:5432/platform'
  _setLevel1ReaderForTests(read)
}

beforeEach(() => {
  delete privateEnv.PLATFORM_ENABLEMENT_DATABASE_URL
  _setLevel1ReaderForTests(null)
  h.createOrgUnit.mockReset().mockResolvedValue({ id: 'ou-1', name: 'AG Beispiel', wants_matrix_room: true, wants_nextcloud_folder: true })
  h.enqueueResources.mockReset().mockResolvedValue(undefined)
  h.provision.mockReset().mockResolvedValue({ overall: 'ok', subsystems: [] })
})

describe('POST /api/groups enqueues the shared-service rows', () => {
  it('level 1 unreadable: matrix and nextcloud are enqueued by level 2 (the rows stay due, the pass makes nothing yet)', async () => {
    enforce(async () => {
      throw new Error('down')
    })
    expect((await POST(postEvent())).status).toBe(201)
    expect(h.enqueueResources).toHaveBeenCalledWith({ __tx: true }, 'ou-1', ['keycloak', 'matrix', 'nextcloud'])
  })

  it('level 1 says off: nothing is enqueued for the shared services', async () => {
    enforce(async () => new Set(['calendar']))
    expect((await POST(postEvent())).status).toBe(201)
    expect(h.enqueueResources).toHaveBeenCalledWith({ __tx: true }, 'ou-1', ['keycloak'])
  })
})

describe('every create path enqueues by what level 2 asks for where level 1 cannot be read', () => {
  const files = ['routes/api/groups/+server.ts', 'routes/api/governance/committees/+server.ts', 'routes/members/committees/new/+page.server.ts']
  for (const file of files) {
    it(`${file} uses enqueueModulesForCurrentTenant and not the strict view`, () => {
      const text = readFileSync(join(SRC, file), 'utf8')
      expect(text).toMatch(/enqueueModulesForCurrentTenant\(locals\)/)
      expect(text).not.toMatch(/effectiveModulesForCurrentTenant/)
    })
  }
})
