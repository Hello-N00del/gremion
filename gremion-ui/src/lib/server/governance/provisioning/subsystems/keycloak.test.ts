import { describe, it, expect, vi } from 'vitest'
import { createKeycloakSubsystem } from './keycloak'
import { KcAdminError } from '../../../keycloak-admin'
import type { OrgUnit } from '../../org-units-db'

const unit = (over: Partial<OrgUnit> = {}): OrgUnit => ({
  id: 'u1', parent_id: null, kind: 'committee', name: 'Vorstand',
  description: null, child_term: null, kind_label: null, authority: 'deciding',
  visibility: 'all_members',
  wants_matrix_room: true, wants_nextcloud_folder: true,
  created_at: new Date(), ...over
})

function fakeKc() {
  return {
    created: [] as string[],
    subgroups: [] as Array<[string, string]>,
    members: new Set<string>(),
    async createGroup(name: string) { this.calls.push('createGroup'); this.created.push(name); return 'kc-top' },
    async createSubgroup(parentId: string, name: string) { this.calls.push('createSubgroup'); this.subgroups.push([parentId, name]); return 'kc-sub' },
    // ensureResource now adopts an existing same-name sibling before creating
    // (idempotent re-provision against leftover Keycloak state). Returning no
    // siblings makes the adopt-by-name miss, so every test falls through to the
    // create / stale-recreate path each one asserts.
    async listGroups() { this.calls.push('listGroups'); return [] as Array<{ id: string; name: string; path: string }> },
    async listSubGroups(_parentId: string) { this.calls.push('listSubGroups'); return [] as Array<{ id: string; name: string; path: string }> },
    // 'stale' is a real Keycloak 404; 'kc-503' is an outage; 'kc-net' a transport
    // failure (timeout / connection refused) that never reached a status code.
    // Every create/list call is recorded so a test can prove nothing else was touched.
    calls: [] as string[],
    async getGroup(id: string) {
      if (id === 'stale') throw new KcAdminError(404, 'Could not find group by id')
      if (id === 'kc-503') throw new KcAdminError(503, 'service unavailable')
      if (id === 'kc-net') throw new Error('fetch failed')
      return { id, name: 'x', path: '/x' }
    },
    async deleteGroup() {},
    moves: [] as Array<[string, string, string]>,
    async moveGroup(parentId: string, childId: string, name: string) { this.moves.push([parentId, childId, name]) },
    async addUserToGroup(userId: string) { this.members.add(userId) },
    async removeUserFromGroup(userId: string) { this.members.delete(userId) },
    async listGroupMembers() { return [...this.members].map((id) => ({ id })) }
  }
}

describe('keycloak subsystem', () => {
  it('creates a top-level group when the node has no parent', async () => {
    const kc = fakeKc()
    const sub = createKeycloakSubsystem(kc as never)
    const r = await sub.ensureResource(unit(), { parentKeycloakGroupId: null }, null)
    expect(r.externalId).toBe('kc-top')
    expect(kc.created).toEqual(['Vorstand'])
  })

  it('creates a subgroup when the node has a parent', async () => {
    const kc = fakeKc()
    const sub = createKeycloakSubsystem(kc as never)
    const r = await sub.ensureResource(unit({ parent_id: 'p' }), { parentKeycloakGroupId: 'kc-parent' }, null)
    expect(r.externalId).toBe('kc-sub')
    expect(kc.subgroups).toEqual([['kc-parent', 'Vorstand']])
  })

  it('reuses an existing group id that still exists', async () => {
    const kc = fakeKc()
    const sub = createKeycloakSubsystem(kc as never)
    const r = await sub.ensureResource(unit(), { parentKeycloakGroupId: null }, 'kc-existing')
    expect(r.externalId).toBe('kc-existing')
    expect(kc.created).toEqual([])
  })

  it('recreates when the stored group id is stale', async () => {
    const kc = fakeKc()
    const sub = createKeycloakSubsystem(kc as never)
    const r = await sub.ensureResource(unit(), { parentKeycloakGroupId: null }, 'stale')
    expect(r.externalId).toBe('kc-top')
    expect(kc.created).toEqual(['Vorstand'])
  })

  it('rethrows a Keycloak 5xx from getGroup and creates nothing', async () => {
    const kc = fakeKc()
    const sub = createKeycloakSubsystem(kc as never)
    const err = await sub
      .ensureResource(unit(), { parentKeycloakGroupId: null }, 'kc-503')
      .catch((e: unknown) => e)
    expect(err).toBeInstanceOf(KcAdminError)
    expect((err as KcAdminError).status).toBe(503)
    expect(kc.calls).toEqual([])
    expect(kc.created).toEqual([])
    expect(kc.subgroups).toEqual([])
  })

  it('rethrows a 5xx for a child unit too, without listing or creating subgroups', async () => {
    const kc = fakeKc()
    const sub = createKeycloakSubsystem(kc as never)
    await expect(
      sub.ensureResource(unit({ parent_id: 'p' }), { parentKeycloakGroupId: 'kc-parent' }, 'kc-503')
    ).rejects.toBeInstanceOf(KcAdminError)
    expect(kc.calls).toEqual([])
  })

  it('rethrows a plain network or timeout error from getGroup and creates nothing', async () => {
    const kc = fakeKc()
    const sub = createKeycloakSubsystem(kc as never)
    await expect(
      sub.ensureResource(unit(), { parentKeycloakGroupId: null }, 'kc-net')
    ).rejects.toThrow('fetch failed')
    expect(kc.calls).toEqual([])
    expect(kc.created).toEqual([])
  })

  it('moves a group under its new parent with the name the group has now', async () => {
    const kc = fakeKc()
    const sub = createKeycloakSubsystem(kc as never)
    await sub.moveResource!('kc-unit', 'kc-parent')
    expect(kc.moves).toEqual([['kc-parent', 'kc-unit', 'x']])
    expect(kc.created).toEqual([])
  })

  it('leaves a group of the platform where it is, and says so', async () => {
    const kc = fakeKc()
    kc.getGroup = async () => ({ id: 'kc-platform', name: 'ref-finanzen', path: '/ref-finanzen' })
    expect(await createKeycloakSubsystem(kc as never).moveResource!('kc-platform', 'kc-parent')).toEqual({ kept: 'platform_group' })
    expect(kc.moves).toEqual([])
  })

  it.each([
    ['a group inside it', { 'kc-a': '/Top/A', 'kc-target': '/Top/A/A1/A2' }, 'kc-target'],
    ['the group itself', { 'kc-a': '/Top/A' }, 'kc-a'],
  ] as const)('leaves a group where it is when the target is %s', async (_what, paths, target) => {
    const kc = fakeKc()
    kc.getGroup = async (id: string) => ({ id, name: 'A', path: (paths as Record<string, string>)[id]! })
    expect(await createKeycloakSubsystem(kc as never).moveResource!('kc-a', target)).toEqual({ kept: 'parent_below_group' })
    expect(kc.moves).toEqual([])
  })

  it('moves a group beside one whose name only starts the same', async () => {
    const kc = fakeKc()
    kc.getGroup = async (id: string) => ({ id, name: 'A', path: id === 'kc-a' ? '/Top/A' : '/Top/A und B' })
    await createKeycloakSubsystem(kc as never).moveResource!('kc-a', 'kc-target')
    expect(kc.moves).toEqual([['kc-target', 'kc-a', 'A']])
  })

  it.each([
    ['kc-503', 'service unavailable'], ['kc-net', 'fetch failed'], ['stale', 'Could not find group'],
  ])('moves nothing while the group cannot be read (%s)', async (id, failure) => {
    const kc = fakeKc()
    await expect(createKeycloakSubsystem(kc as never).moveResource!(id, 'kc-parent')).rejects.toThrow(failure)
    expect(kc.moves).toEqual([])
  })

  it('reconcileMembers adds only the missing members', async () => {
    const kc = fakeKc()
    kc.members.add('a')
    const sub = createKeycloakSubsystem(kc as never)
    await sub.reconcileMembers('kc-top', ['a', 'b'])
    expect([...kc.members].sort()).toEqual(['a', 'b'])
  })
})

describe('keycloak subsystem: one group per unit', () => {
  const OWN_NAME = /^Vorstand \([0-9a-f]{8}\)$/
  const group = (id: string, name: string) => ({ id, name, path: `/${name}` })
  /** The claim of a ledger in which other units' rows hold `held`. */
  const ctx = (held: string[] = [], parentKeycloakGroupId: string | null = null) => ({
    parentKeycloakGroupId,
    claimExternalId: async (id: string) => !held.includes(id),
  })

  it('takes the group of its name when no other unit holds it', async () => {
    const kc = fakeKc()
    kc.listGroups = async () => [group('kc-a', 'Vorstand')]
    const r = await createKeycloakSubsystem(kc as never).ensureResource(unit(), ctx(), null)
    expect(r.externalId).toBe('kc-a')
    expect(kc.created).toEqual([])
  })

  it('a unit named like another gets a group of its own', async () => {
    const kc = fakeKc()
    kc.listGroups = async () => [group('kc-a', 'Vorstand')]
    const r = await createKeycloakSubsystem(kc as never).ensureResource(unit(), ctx(['kc-a']), null)
    expect(r.externalId).toBe('kc-top')
    expect(kc.created).toEqual([expect.stringMatching(OWN_NAME)])
  })

  it('does the same below a parent', async () => {
    const kc = fakeKc()
    kc.listSubGroups = async () => [group('kc-a', 'Vorstand')]
    const r = await createKeycloakSubsystem(kc as never).ensureResource(unit({ parent_id: 'p' }), ctx(['kc-a'], 'kc-parent'), null)
    expect(r.externalId).toBe('kc-sub')
    expect(kc.subgroups).toEqual([['kc-parent', expect.stringMatching(OWN_NAME)]])
  })

  it('a re-run finds the group of its own again and creates none', async () => {
    const kc = fakeKc()
    kc.listGroups = async () => [group('kc-a', 'Vorstand')]
    const sub = createKeycloakSubsystem(kc as never)
    await sub.ensureResource(unit(), ctx(['kc-a']), null)
    const ownName = kc.created[0]!
    kc.listGroups = async () => [group('kc-a', 'Vorstand'), group('kc-own', ownName)]
    const r = await sub.ensureResource(unit(), ctx(['kc-a']), null)
    expect(r.externalId).toBe('kc-own')
    expect(kc.created).toHaveLength(1)
  })

  it('gives each unit a name of its own', async () => {
    const kc = fakeKc()
    kc.listGroups = async () => [group('kc-a', 'Vorstand')]
    const sub = createKeycloakSubsystem(kc as never)
    await sub.ensureResource(unit({ id: 'u2' }), ctx(['kc-a']), null)
    await sub.ensureResource(unit({ id: 'u3' }), ctx(['kc-a']), null)
    expect(new Set(kc.created).size).toBe(2)
  })

  it('returns no group that the ledger refuses', async () => {
    const kc = fakeKc()
    const sub = createKeycloakSubsystem(kc as never)
    await expect(sub.ensureResource(unit(), ctx(['kc-top']), null)).rejects.toThrow('belongs to another unit')
  })
})

describe('keycloak subsystem: the groups of the platform and its modules', () => {
  const group = (id: string, name: string, path = `/${name}`) => ({ id, name, path })
  const ctx = (parentKeycloakGroupId: string | null = null) => {
    const claimed: string[] = []
    return { claimed, parentKeycloakGroupId, claimExternalId: async (id: string) => { claimed.push(id); return true } }
  }

  it.each(['admin', 'login', 'it-admin', 'ref-finanzen', 'ref-finanzen-hv'])(
    'a unit named %s neither takes over that group nor makes one of that name', async (name) => {
      const kc = fakeKc()
      kc.listGroups = async () => [group('kc-platform', name)]
      const c = ctx()
      const r = await createKeycloakSubsystem(kc as never).ensureResource(unit({ name }), c, null)
      expect(r.externalId).toBe('kc-top')
      expect(c.claimed).toEqual(['kc-top'])
      expect(kc.created).toEqual([expect.stringMatching(new RegExp(`^${name} \\([0-9a-f]{8}\\)$`))])
    })

  it('the same holds below a parent', async () => {
    const kc = fakeKc()
    const r = await createKeycloakSubsystem(kc as never).ensureResource(unit({ name: 'admin', parent_id: 'p' }), ctx('kc-parent'), null)
    expect(r.externalId).toBe('kc-sub')
    expect(kc.subgroups).toEqual([['kc-parent', expect.stringMatching(/^admin \([0-9a-f]{8}\)$/)]])
  })

  const removing = (held: { id: string; name: string; path: string }) => {
    const kc = fakeKc()
    const deleted: string[] = []
    kc.getGroup = async () => held
    kc.deleteGroup = async (id?: string) => { deleted.push(id!) }
    return { kc, deleted }
  }

  it('the removal of a unit whose row holds a platform group keeps that group, and says so', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { kc, deleted } = removing(group('kc-platform', 'admin'))
    expect(await createKeycloakSubsystem(kc as never).removeResource('kc-platform')).toEqual({ kept: true })
    expect(deleted).toEqual([])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('kc-platform'))
    warn.mockRestore()
  })

  it.each([
    group('kc-own', 'Vorstand'),
    group('kc-sub-of-a-unit', 'admin', '/Vorstand/admin'),
  ])('removes the group $path of a unit', async (held) => {
    const { kc, deleted } = removing(held)
    expect(await createKeycloakSubsystem(kc as never).removeResource(held.id)).toBeUndefined()
    expect(deleted).toEqual([held.id])
  })

  it('removes nothing while the group cannot be read', async () => {
    const { kc, deleted } = removing(group('x', 'x'))
    kc.getGroup = async () => { throw new KcAdminError(503, 'service unavailable') }
    await expect(createKeycloakSubsystem(kc as never).removeResource('x')).rejects.toThrow('service unavailable')
    expect(deleted).toEqual([])
  })
})
