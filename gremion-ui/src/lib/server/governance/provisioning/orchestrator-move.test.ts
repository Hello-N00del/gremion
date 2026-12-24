// @vitest-environment node
//
// A committee that is moved takes its sign-in group with it, so the group tree stays the unit tree. A group that another unit's row holds too, or
// the platform's own, stays where it is. The move is one step after the saved change; it never fails the save, and a move that was not carried
// out is said in the answer.
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Row = { status: string; external_id: string | null }
const h = vi.hoisted(() => ({
  parent: 'old' as string | null,
  rows: {} as Record<string, Row>,
  events: [] as string[],
  adaptersBuilt: 0,
  /** group ids that another unit's row holds too */
  held: [] as string[],
}))

vi.mock('../../db', () => ({ getDb: () => ({ begin: async (fn: (tx: unknown) => unknown) => fn({}) }) }))
vi.mock('../../config', () => ({ readConfig: () => ({ modules: undefined }) }))
vi.mock('../../keycloak-admin', () => ({ getKeycloakAdminClientForCurrentTenant: vi.fn() }))
vi.mock('$lib/server/modules/runtime-registry', () => ({ buildModuleProvisioningSubsystems: vi.fn(() => ({})) }))
vi.mock('./subsystems/keycloak', () => ({
  createKeycloakSubsystem: vi.fn(() => {
    h.adaptersBuilt++
    return fake()
  }),
}))
vi.mock('../../roster/cutover-lock', () => ({
  takeRosterLock: vi.fn(async () => 'app'), setRosterWriter: vi.fn(), withRosterWriteLock: vi.fn(),
}))
vi.mock('../org-units-db', () => ({
  getOrgUnit: vi.fn(async (...args: unknown[]) => ({ id: 'u1', name: 'Vorstand', parent_id: h.parent, wants_matrix_room: false, wants_nextcloud_folder: false, args: args.length })),
  updateOrgUnit: vi.fn(async (_tx: unknown, _id: string, patch: { name?: string; parentId?: string | null }) => {
    if (patch.parentId !== undefined) h.parent = patch.parentId
    return { id: 'u1', name: patch.name ?? 'Vorstand', parent_id: h.parent, wants_matrix_room: false, wants_nextcloud_folder: false }
  }),
  listOrgUnitMembers: vi.fn(async () => []),
  addOrgUnitMember: vi.fn(), removeOrgUnitMember: vi.fn(), setSubsystemWanted: vi.fn(), isMemberOf: vi.fn(),
}))
vi.mock('./ledger', () => ({
  ensureResourceRow: vi.fn(async () => undefined),
  getResource: vi.fn(async (unit: string, sub: string) => h.rows[`${unit}:${sub}`] ?? null),
  getResources: vi.fn(async () => []), enqueueResources: vi.fn(), detachResource: vi.fn(), requestResync: vi.fn(), postponeResource: vi.fn(),
  getResourceMark: vi.fn(async () => null), markResourceOk: vi.fn(), markResourceOkIfUnchanged: vi.fn(), markResourceFailed: vi.fn(),
  recordResourceExternalId: vi.fn(), keepResourceDue: vi.fn(),
  resourceHeldByAnotherUnit: vi.fn(async (_unit: string, sub: string, id: string) => sub === 'keycloak' && h.held.includes(id)),
}))

import { runWithRequestStore } from '$lib/rights/request-store'
import { withWarnings } from '../committee-route'
import { updateOrgUnitProvisioned } from './orchestrator'
import type { Adapters, ProvisioningSubsystem } from './types'

let moveFails: Error | null = null
function fake(): ProvisioningSubsystem {
  return {
    name: 'keycloak',
    async ensureResource() { return { externalId: 'made' } },
    async removeResource() {}, async addMember() {}, async removeMember() {},
    async reconcileMembers() { h.events.push('pass') },
    async moveResource(id, parent) {
      if (moveFails) throw moveFails
      h.events.push(`move ${id} under ${parent}`)
    },
  }
}
const adapters = (): Adapters => ({ keycloak: fake(), matrix: fake(), nextcloud: fake() })
/** The change as the committee route makes it: inside a request, its answer with what the request collected. */
const patched = (patch: { name?: string; parentId?: string | null }, using: Adapters | undefined = adapters()) =>
  runWithRequestStore({}, async () => withWarnings({ success: true, data: await updateOrgUnitProvisioned('u1', patch, using) }))

const group = (id: string | null, status = 'ok'): Row => ({ status, external_id: id })

beforeEach(() => {
  h.parent = 'old'
  // the old parent has a group too, so a move asked for by mistake is carried out and seen
  h.rows = { 'u1:keycloak': group('kc-unit'), 'old:keycloak': group('kc-old'), 'new:keycloak': group('kc-new') }
  h.events = []
  h.adaptersBuilt = 0
  h.held = []
  moveFails = null
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

describe('the sign-in group of a moved committee', () => {
  it('goes under the group of the new parent', async () => {
    const answer = await patched({ parentId: 'new' })
    expect(h.events).toEqual(['move kc-unit under kc-new'])
    expect(answer).not.toHaveProperty('warnings')
  })

  it('is moved before the pass that a new name starts', async () => {
    await patched({ name: 'Praesidium', parentId: 'new' })
    expect(h.events).toEqual(['move kc-unit under kc-new', 'pass'])
  })

  it('stays where it is on a rename, and when the parent did not change', async () => {
    const renamed = await patched({ name: 'Praesidium' })
    const unchanged = await patched({ parentId: 'old' })
    expect(h.events.filter((e) => e.startsWith('move'))).toEqual([])
    expect(renamed).not.toHaveProperty('warnings')
    expect(unchanged).not.toHaveProperty('warnings')
  })

  it('is not asked for where the committee has no group yet, and no client is built for it', async () => {
    h.rows = { 'u1:keycloak': group(null, 'pending'), 'new:keycloak': group('kc-new') }
    const answer = await patched({ parentId: 'new' }, undefined)
    expect(h.events).toEqual([])
    expect(h.adaptersBuilt).toBe(0)
    expect(answer).not.toHaveProperty('warnings')
  })

  it('is moved with the real adapter list when the caller passes none', async () => {
    await patched({ parentId: 'new' }, undefined)
    expect(h.events).toEqual(['move kc-unit under kc-new'])
  })

  it('a move that fails leaves the change saved and says so, without the upstream text', async () => {
    moveFails = Object.assign(new Error('a text that must not be logged'), { name: 'KcAdminError' })
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const answer = await patched({ parentId: 'new' })
    expect(answer.data).toMatchObject({ parent_id: 'new' })
    expect(answer.warnings).toEqual([{ code: 'group_move_failed', detail: 'KcAdminError' }])
    expect(JSON.stringify(log.mock.calls)).toContain('u1')
    expect(JSON.stringify(log.mock.calls)).not.toContain('a text that must not be logged')
  })

  it('a new parent without a group cannot take it, which is said too', async () => {
    h.rows = { 'u1:keycloak': group('kc-unit') }
    const answer = await patched({ parentId: 'new' })
    expect(h.events).toEqual([])
    expect(answer.warnings).toEqual([{ code: 'group_move_failed', detail: 'parent_without_group' }])
  })

  it('a group that another unit holds too stays where it is, which is said', async () => {
    h.held = ['kc-unit']
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const answer = await patched({ parentId: 'new' }, undefined)
    expect(answer.data).toMatchObject({ parent_id: 'new' })
    expect(answer.warnings).toEqual([{ code: 'group_move_failed', detail: 'held_by_another_unit' }])
    expect(h.events).toEqual([])
    expect(h.adaptersBuilt).toBe(0)
    expect(JSON.stringify(log.mock.calls)).toContain('unit u1: its sign-in group was not moved')
    expect(JSON.stringify(log.mock.calls)).toContain('held_by_another_unit')
  })
})

// The same step with the Keycloak adapter itself, against a fake client: what it reads about a group decides whether it is moved.
describe('the sign-in group of a moved committee, as Keycloak holds it', () => {
  const moves: Array<[string, string, string]> = []
  const moving = async (getGroup: () => Promise<{ id: string; name: string; path: string }>) => {
    moves.length = 0
    const { createKeycloakSubsystem } = await vi.importActual<typeof import('./subsystems/keycloak')>('./subsystems/keycloak')
    const kc = { getGroup, async moveGroup(parent: string, child: string, name: string) { moves.push([parent, child, name]) } }
    return patched({ parentId: 'new' }, { ...adapters(), keycloak: createKeycloakSubsystem(kc as never) })
  }

  it('a group of the platform stays where it is, which is said', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const answer = await moving(async () => ({ id: 'kc-unit', name: 'admin', path: '/admin' }))
    expect(moves).toEqual([])
    expect(answer.data).toMatchObject({ parent_id: 'new' })
    expect(answer.warnings).toEqual([{ code: 'group_move_failed', detail: 'platform_group' }])
  })

  it('a unit group of such a name below another group is moved', async () => {
    const answer = await moving(async () => ({ id: 'kc-unit', name: 'admin', path: '/Vorstand/admin' }))
    expect(moves).toEqual([['kc-new', 'kc-unit', 'admin']])
    expect(answer).not.toHaveProperty('warnings')
  })

  it('a group that cannot be read is not moved, which is said', async () => {
    const answer = await moving(async () => { throw Object.assign(new Error('a text that must not be logged'), { name: 'KcAdminError' }) })
    expect(moves).toEqual([])
    expect(answer.warnings).toEqual([{ code: 'group_move_failed', detail: 'KcAdminError' }])
  })
})
