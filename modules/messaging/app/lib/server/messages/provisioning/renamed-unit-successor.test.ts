// @vitest-environment node
//
// A unit is renamed and another one is created under its old name: the second gets a sign-in group, a chat room and a folder of its own. The
// provisioning engine and the three adapters are the real ones; the ledger and the three systems are kept in memory.
import { describe, expect, it, vi } from 'vitest'

type Row = { status: string; external_id: string | null }
const h = vi.hoisted(() => ({
  units: {} as Record<string, { id: string; name: string; parent_id: string | null; wants_matrix_room: boolean; wants_nextcloud_folder: boolean }>,
  members: {} as Record<string, string[]>,
  rows: {} as Record<string, Row>,
}))

vi.mock('../../db', () => ({ getDb: () => ({ begin: async (fn: (tx: unknown) => unknown) => fn({}) }) }))
vi.mock('../../config', () => ({ readConfig: () => ({ modules: undefined }) }))
vi.mock('../../keycloak-admin', () => ({ getKeycloakAdminClientForCurrentTenant: vi.fn(), KcAdminError: class extends Error {} }))
vi.mock('$lib/server/modules/runtime-registry', () => ({ buildModuleProvisioningSubsystems: vi.fn(() => ({})) }))
vi.mock('../../rollout', () => ({ getRollout: vi.fn(async () => 'app') }))
vi.mock('../../roster/cutover-lock', () => ({ takeRosterLock: vi.fn(async () => 'app'), setRosterWriter: vi.fn(), withRosterWriteLock: vi.fn() }))
vi.mock('../../governance/org-units-db', () => ({
  getOrgUnit: vi.fn(async (...args: unknown[]) => h.units[args.at(-1) as string] ?? null),
  updateOrgUnit: vi.fn(async (_tx: unknown, id: string, patch: { name: string }) => (h.units[id] = { ...h.units[id]!, name: patch.name })),
  listOrgUnitMembers: vi.fn(async (id: string) => (h.members[id] ?? []).map((user_keycloak_id) => ({ user_keycloak_id }))),
  addOrgUnitMember: vi.fn(), removeOrgUnitMember: vi.fn(), setSubsystemWanted: vi.fn(), isMemberOf: vi.fn(),
}))
vi.mock('../../governance/provisioning/ledger', () => {
  const at = (unit: string, sub: string): Row => (h.rows[`${unit}:${sub}`] ??= { status: 'pending', external_id: null })
  const heldElsewhere = (unit: string, sub: string, id: string) =>
    Object.entries(h.rows).some(([key, row]) => key !== `${unit}:${sub}` && key.endsWith(`:${sub}`) && row.external_id === id)
  return {
    ensureResourceRow: vi.fn(async (unit: string, sub: string) => void at(unit, sub)),
    getResource: vi.fn(async (unit: string, sub: string) => h.rows[`${unit}:${sub}`] ?? null),
    getResourceMark: vi.fn(async () => null),
    claimResourceExternalId: vi.fn(async (unit: string, sub: string, id: string) => {
      if (heldElsewhere(unit, sub, id)) return false
      at(unit, sub).external_id = id
      return true
    }),
    recordResourceExternalId: vi.fn(async (unit: string, sub: string, id: string) => void (at(unit, sub).external_id = id)),
    markResourceOk: vi.fn(async (unit: string, sub: string, id: string) => void Object.assign(at(unit, sub), { status: 'ok', external_id: id })),
    markResourceFailed: vi.fn(async (unit: string, sub: string) => void (at(unit, sub).status = 'failed')),
    requestResync: vi.fn(async (_tx: unknown, unit: string, subs: string[]) => subs.forEach((sub) => void (at(unit, sub).status = 'pending'))),
    postponeResource: vi.fn(),
  }
})

import { createNextcloudSubsystem } from '../../files/provisioning/nextcloud-subsystem'
import { provisionOrgUnit, updateOrgUnitProvisioned } from '../../governance/provisioning/orchestrator'
import { createKeycloakSubsystem } from '../../governance/provisioning/subsystems/keycloak'
import type { Adapters } from '../../governance/provisioning/types'
import { createMatrixSubsystem } from './matrix-subsystem'

function systems() {
  const groups: Array<{ id: string; name: string; path: string; members: string[] }> = []
  const aliases = new Map<string, string>()
  const joined: Array<[string, string]> = []
  const folders: Array<{ id: number; mountPoint: string; groups: string[]; groupPermissions: Record<string, number> }> = []
  let rooms = 0
  const user = async (id: string) => ({ id, username: `name-${id}`, firstName: 'First', lastName: 'Last', email: `${id}@example.org` })
  const kc = {
    listGroups: async () => [...groups],
    createGroup: async (name: string) => {
      const id = `group-${groups.length + 1}`
      groups.push({ id, name, path: `/${name}`, members: [] })
      return id
    },
    getGroup: async (id: string) => groups.find((g) => g.id === id)!,
    listGroupMembers: async (id: string) => groups.find((g) => g.id === id)!.members.map((m) => ({ id: m })),
    addUserToGroup: async (userId: string, id: string) => void groups.find((g) => g.id === id)!.members.push(userId),
    getUser: user,
  }
  const matrix = {
    getRoomIdByAlias: async (alias: string) => aliases.get(alias) ?? null,
    createRoom: async (_name: string, _topic: string, localpart?: string) => {
      const id = `!room-${++rooms}:srv`
      if (localpart) aliases.set(`#${localpart}:srv`, id)
      return id
    },
  }
  const synapse = { createUser: async () => {}, forceJoinRoom: async (room: string, who: string) => void joined.push([room, who]) }
  const nc = {
    createGroup: async () => {},
    listGroupMembers: async () => [],
    listGroupFolders: async () => folders.map((f) => ({ ...f })),
    createGroupFolder: async (mountPoint: string) => {
      const folder = { id: folders.length + 1, mountPoint, groups: [], groupPermissions: {} }
      folders.push(folder)
      return folder
    },
    assignGroupFolderPermissions: async (id: number, groupId: string, bits: number) => {
      const folder = folders.find((f) => f.id === id)!
      folder.groups.push(groupId)
      folder.groupPermissions[groupId] = bits
    },
    renameGroupFolder: async (id: number, mountPoint: string) => void (folders.find((f) => f.id === id)!.mountPoint = mountPoint),
    provisionOidcUser: async () => {},
    addUserToGroup: async () => {},
  }
  const adapters: Adapters = {
    keycloak: createKeycloakSubsystem(kc as never),
    matrix: createMatrixSubsystem({ matrix, synapse: synapse as never, kc: kc as never, isRoomArchived: async () => false }, 'srv'),
    nextcloud: createNextcloudSubsystem({ nc: nc as never, kc: kc as never }, 1, { key: 'k' }),
  }
  return { adapters, groups, joined, folders }
}

const unit = (id: string, name: string) => ({ id, name, parent_id: null, wants_matrix_room: true, wants_nextcloud_folder: true })
const idsOf = (id: string) => ['keycloak', 'matrix', 'nextcloud'].map((sub) => h.rows[`${id}:${sub}`]?.external_id)

describe('a unit created under the old name of a renamed one', () => {
  it('gets a sign-in group, a chat room and a folder of its own', async () => {
    const s = systems()
    const [first, second] = ['00000000-0000-7000-8000-000000000001', '00000000-0000-7000-8000-000000000002']
    h.units[first] = unit(first, 'Finanzen')
    expect((await provisionOrgUnit(first, s.adapters)).overall).toBe('ok')
    await updateOrgUnitProvisioned(first, { name: 'Haushalt' }, s.adapters)
    const before = idsOf(first)

    h.units[second] = unit(second, 'Finanzen')
    h.members[second] = ['new-member']
    expect((await provisionOrgUnit(second, s.adapters)).overall).toBe('ok')

    const [group, room, folder] = idsOf(second)
    expect(before).toEqual(['group-1', '!room-1:srv', expect.stringMatching(/^1:/)])
    expect(idsOf(first)).toEqual(before)
    expect([group, room, folder?.split(':')[0]]).toEqual(['group-2', '!room-2:srv', '2'])
    expect(s.groups.map((g) => g.members)).toEqual([[], ['new-member']])
    expect(s.joined).toEqual([['!room-2:srv', '@name-new-member:srv']])
    expect(s.folders.map((f) => f.mountPoint.split(' (')[0])).toEqual(['Haushalt', 'Finanzen'])
  })
})
