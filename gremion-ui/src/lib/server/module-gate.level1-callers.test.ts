import { describe, it, expect, vi, beforeEach } from 'vitest'

// TASK-044-b: the callers that decide whether the shared Nextcloud and Matrix are used for a customer
// (protocol documents, committee rooms and folders) follow the effective module state, not config.modules
// alone. With level 1 off and level 2 on nothing is created in the shared services. Each family has its
// level-1-off / level-2-on case here; the sink of the files module has its own in its module test.

const privateEnv = vi.hoisted(() => ({}) as Record<string, string | undefined>)
const h = vi.hoisted(() => ({
  modules: { files: true, messages: true } as Record<string, boolean>,
  port: { marker: 'port' } as unknown,
}))
vi.mock('$env/dynamic/private', () => ({ env: privateEnv }))
vi.mock('$lib/server/tenant/context', () => ({ getTenant: () => ({ id: 'cust-1' }) }))
vi.mock('$lib/server/config', () => ({ readConfig: () => ({ modules: h.modules }) }))
vi.mock('$lib/server/modules/runtime-registry', () => ({ getProtocolDocumentPort: () => h.port, buildModuleProvisioningSubsystems: () => ({}) }))
vi.mock('$lib/server/db', () => ({ getDb: () => ({}) }))
vi.mock('$lib/server/keycloak-admin', () => ({ getKeycloakAdminClientForCurrentTenant: () => ({}) }))

import { effectiveModulesForCurrentTenant, enqueueModulesForCurrentTenant, isModuleServedForTenant } from './module-gate'
import { getTenantProtocolDocumentPort } from '$lib/server/protocols/document-port'
import { wantedSubsystems } from '$lib/server/governance/provisioning/orchestrator'
import { _setLevel1ReaderForTests } from './module-level1'

const unit = { wants_matrix_room: true, wants_nextcloud_folder: true }

function enforce(read: (customerId: string) => Promise<ReadonlySet<string>>) {
  privateEnv.PLATFORM_ENABLEMENT_DATABASE_URL = 'postgresql://reader@db.example.org:5432/platform'
  const spy = vi.fn(read)
  _setLevel1ReaderForTests(spy)
  return spy
}

beforeEach(() => {
  delete privateEnv.PLATFORM_ENABLEMENT_DATABASE_URL
  _setLevel1ReaderForTests(null)
  h.modules = { files: true, messages: true }
})

describe('isModuleServedForTenant (no request, the customer named)', () => {
  it('level 1 off, level 2 true: not served', async () => {
    const read = enforce(async () => new Set(['calendar']))
    expect(await isModuleServedForTenant('files', 'cust-9', true)).toBe(false)
    expect(read).toHaveBeenCalledWith('cust-9')
  })
  it('level 1 on, level 2 true: served; level 2 false: not served and level 1 is not read', async () => {
    const read = enforce(async () => new Set(['files']))
    expect(await isModuleServedForTenant('files', 'cust-9', true)).toBe(true)
    read.mockClear()
    expect(await isModuleServedForTenant('files', 'cust-9', false)).toBe(false)
    expect(read).not.toHaveBeenCalled()
  })
  it('level 1 unreadable: not served', async () => {
    enforce(async () => {
      throw new Error('down')
    })
    expect(await isModuleServedForTenant('files', 'cust-9', true)).toBe(false)
  })
  it('level 1 not enforced: level 2 decides, as before', async () => {
    expect(await isModuleServedForTenant('files', 'cust-9', true)).toBe(true)
    expect(await isModuleServedForTenant('files', 'cust-9', false)).toBe(false)
  })
})

describe('the protocol document port', () => {
  it('level 1 off + level 2 true: no port, the protocol routes take their in-app path', async () => {
    enforce(async () => new Set(['calendar']))
    expect(await getTenantProtocolDocumentPort()).toBeUndefined()
  })
  it('level 1 on + level 2 true: the port', async () => {
    enforce(async () => new Set(['files']))
    expect(await getTenantProtocolDocumentPort()).toBe(h.port)
  })
  it('level 2 absent: no port, as before', async () => {
    h.modules = {}
    enforce(async () => new Set(['files']))
    expect(await getTenantProtocolDocumentPort()).toBeUndefined()
  })
  it('level 1 not enforced: the port follows level 2', async () => {
    expect(await getTenantProtocolDocumentPort()).toBe(h.port)
  })
})

describe('committee rooms and folders (wantedSubsystems with the effective modules)', () => {
  it('level 1 off for messaging and files: only keycloak, although level 2 is on', async () => {
    enforce(async () => new Set(['calendar']))
    const modules = await effectiveModulesForCurrentTenant()
    expect(wantedSubsystems(unit, modules)).toEqual(['keycloak'])
  })
  it('level 1 on for files only: the folder, no room', async () => {
    enforce(async () => new Set(['files']))
    expect(wantedSubsystems(unit, await effectiveModulesForCurrentTenant())).toEqual(['keycloak', 'nextcloud'])
  })
  it('level 1 unreadable: only keycloak (fail closed)', async () => {
    enforce(async () => {
      throw new Error('down')
    })
    expect(wantedSubsystems(unit, await effectiveModulesForCurrentTenant())).toEqual(['keycloak'])
  })
  it('level 1 not enforced: both, as before', async () => {
    expect(wantedSubsystems(unit, await effectiveModulesForCurrentTenant())).toEqual(['keycloak', 'matrix', 'nextcloud'])
  })
})

describe('enqueueing the rows of a new unit (enqueueModulesForCurrentTenant)', () => {
  const down = async () => {
    throw new Error('down')
  }
  it('level 1 unreadable: enqueued by level 2, so the row exists and the provisioning pass retries it', async () => {
    enforce(down)
    expect(wantedSubsystems(unit, await enqueueModulesForCurrentTenant())).toEqual(['keycloak', 'matrix', 'nextcloud'])
  })
  it('level 1 unreadable and level 2 off for files: no folder row', async () => {
    h.modules = { files: false, messages: true }
    enforce(down)
    expect(wantedSubsystems(unit, await enqueueModulesForCurrentTenant())).toEqual(['keycloak', 'matrix'])
  })
  it('level 1 says off: nothing is enqueued for the shared services', async () => {
    enforce(async () => new Set(['calendar']))
    expect(wantedSubsystems(unit, await enqueueModulesForCurrentTenant())).toEqual(['keycloak'])
  })
  it('level 1 on for files only: the folder row, no room row', async () => {
    enforce(async () => new Set(['files']))
    expect(wantedSubsystems(unit, await enqueueModulesForCurrentTenant())).toEqual(['keycloak', 'nextcloud'])
  })
  it('level 1 not enforced: both, as before; one read per request memo', async () => {
    expect(wantedSubsystems(unit, await enqueueModulesForCurrentTenant())).toEqual(['keycloak', 'matrix', 'nextcloud'])
    const read = enforce(async () => new Set(['files', 'messaging']))
    const memo = {}
    await enqueueModulesForCurrentTenant(memo)
    await enqueueModulesForCurrentTenant(memo)
    expect(read).toHaveBeenCalledTimes(1)
  })
})
