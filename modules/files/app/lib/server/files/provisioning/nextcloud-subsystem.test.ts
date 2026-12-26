import { describe, it, expect, vi, afterEach } from 'vitest'
import { createNextcloudSubsystem } from './nextcloud-subsystem'
import { NextcloudClient, NextcloudResponseError } from '../nextcloud-client'
import type { OrgUnit } from '../../governance/org-units-db'
import { unitMountPoint } from '../namespace'

const unit: OrgUnit = {
  id: 'abc', parent_id: null, kind: 'committee', name: 'Vorstand',
  description: null, child_term: null, kind_label: null, authority: 'deciding',
  visibility: 'all_members',
  wants_matrix_room: true, wants_nextcloud_folder: true, created_at: new Date()
}

/** The mount point a folder of this unit has today, in the customer `key`. */
const mp = (key: string, u: { id: string; name: string } = unit) => unitMountPoint(key, u.name, u.id)
const MP = mp('k1')

type FakeFolder = { id: number; mountPoint: string; groups: string[]; groupPermissions?: Record<string, number> }

function fakeNc(existingFolders: FakeFolder[] = []) {
  return {
    groups: new Set<string>(),
    folders: [] as string[],
    membership: [] as Array<[string, string]>,
    /** who is in each group now */
    inGroup: new Map<string, Set<string>>(),
    /** accounts whose removal Nextcloud answers as done and does not carry out */
    stuck: new Set<string>(),
    provisioned: [] as Array<{ providerId: number; userId: string; displayName?: string | null; email?: string | null }>,
    callOrder: [] as string[],
    deleted: [] as number[],
    grants: [] as Array<[number, string]>,
    /** every folder Nextcloud holds: the pre-existing ones plus what createGroupFolder made */
    _existingFolders: existingFolders.map((f) => ({ ...f, groups: [...f.groups] })),
    _nextId: 77,
    /** number of upcoming grants that fail before anything is granted */
    failGrants: 0,
    /** number of upcoming grants that add the group and then fail to set its permissions */
    failPermissionStep: 0,
    /** what a group is given when it is added, before its permissions are set */
    addedGroupPermissions: 0,
    permissionSets: [] as Array<[number, string, number]>,
    /** runs at the start of every grant, to observe what the caller had recorded by then */
    onGrant: undefined as undefined | (() => void),
    async createGroup(g: string) { this.groups.add(g) },
    async deleteGroup(g: string) { this.groups.delete(g) },
    async listGroupFolders() {
      return this._existingFolders.map((f) => ({
        ...f, groups: [...f.groups], ...(f.groupPermissions ? { groupPermissions: { ...f.groupPermissions } } : {})
      }))
    },
    async createGroupFolder(requested: string) {
      const mp = requested.trim() // groupfolders trims the mount point it is given
      // the folder list spans the whole Nextcloud: a mount point is unique on it, whoever owns the folder
      if (this._existingFolders.some((f) => f.mountPoint === mp)) {
        throw new Error('Nextcloud POST /index.php/apps/groupfolders/folders → 400: Mount point already exists')
      }
      this.folders.push(mp)
      const id = this._nextId++
      this._existingFolders.push({ id, mountPoint: mp, groups: [] })
      return { id, mountPoint: mp }
    },
    async assignGroupFolderPermissions(folderId: number, groupId: string) {
      this.onGrant?.()
      if (this.failGrants > 0) { this.failGrants--; throw new Error('groupfolders: add group refused') }
      this.grants.push([folderId, groupId])
      const folder = this._existingFolders.find((f) => f.id === folderId)
      if (!folder) throw new Error('no such folder')
      // like the real server: adding a group the folder already carries is refused
      if (folder.groups.includes(groupId)) {
        throw new Error(`Nextcloud POST /index.php/apps/groupfolders/folders/${folderId}/groups → 400: Group already assigned to this Groupfolder`)
      }
      folder.groups.push(groupId)
      folder.groupPermissions = { ...folder.groupPermissions, [groupId]: this.addedGroupPermissions }
      if (this.failPermissionStep > 0) { this.failPermissionStep--; throw new Error('groupfolders: set permissions refused') }
      folder.groupPermissions[groupId] = 31
    },
    async setGroupFolderPermissions(folderId: number, groupId: string, permissions: number) {
      this.permissionSets.push([folderId, groupId, permissions])
      const folder = this._existingFolders.find((f) => f.id === folderId)
      if (!folder) throw new Error('no such folder')
      folder.groupPermissions = { ...folder.groupPermissions, [groupId]: permissions }
    },
    /** every rename Nextcloud accepted: [folder id, new mount point] */
    renames: [] as Array<[number, string]>,
    /** number of upcoming renames Nextcloud refuses */
    failRenames: 0,
    async renameGroupFolder(folderId: number, requested: string) {
      const mp = requested.trim()
      if (this.failRenames > 0) { this.failRenames--; throw new Error('groupfolders: rename refused') }
      if (this._existingFolders.some((f) => f.mountPoint === mp && f.id !== folderId)) {
        throw new Error('Nextcloud POST /index.php/apps/groupfolders/folders/mountpoint → 400: Mount point already exists')
      }
      const folder = this._existingFolders.find((f) => f.id === folderId)
      if (!folder) throw new Error('no such folder')
      folder.mountPoint = mp
      this.renames.push([folderId, mp])
    },
    async deleteGroupFolder(id: number) {
      this.deleted.push(id)
      this._existingFolders = this._existingFolders.filter((f) => f.id !== id)
    },
    async provisionOidcUser(data: { providerId: number; userId: string; displayName?: string | null; email?: string | null }) {
      this.provisioned.push(data); this.callOrder.push('provision')
    },
    async addUserToGroup(u: string, g: string) {
      this.membership.push([u, g]); this.callOrder.push('addToGroup')
      this.inGroup.set(g, (this.inGroup.get(g) ?? new Set<string>()).add(u))
    },
    async listGroupMembers(g: string) { return [...(this.inGroup.get(g) ?? [])] },
    async removeUserFromGroup(u: string, g: string) { if (!this.stuck.has(u)) this.inGroup.get(g)?.delete(u) }
  }
}

function fakeKc() {
  return {
    async getUser(id: string) {
      return {
        id, username: `user-${id}`, email: `${id}@stura.de`,
        firstName: 'Max', lastName: 'Muster', enabled: true, emailVerified: true
      }
    }
  }
}

function subsystem(nc: ReturnType<typeof fakeNc>, kc = fakeKc(), providerId = 1, key = 'k1') {
  return createNextcloudSubsystem({ nc: nc as never, kc: kc as never }, providerId, { key })
}

describe('nextcloud subsystem', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

  it('creates the group + folder and returns the composite external id', async () => {
    const nc = fakeNc()
    const r = await subsystem(nc).ensureResource(unit, { parentKeycloakGroupId: null }, null)
    expect(r.externalId).toBe('77:ou-k1-abc')
    expect(nc.groups.has('ou-k1-abc')).toBe(true)
  })

  describe('adopt-by-name (idempotent folder creation)', () => {
    it('adopts an existing folder by mountpoint instead of minting a duplicate', async () => {
      const nc = fakeNc([{ id: 42, mountPoint: MP, groups: ['ou-k1-abc'] }])
      const r = await subsystem(nc).ensureResource(unit, { parentKeycloakGroupId: null }, null)
      expect(nc.folders).toHaveLength(0) // createGroupFolder NOT called
      expect(r.externalId).toContain('42')
    })

    it('calls createGroupFolder once when no existing folder matches (normal path)', async () => {
      const nc = fakeNc([{ id: 5, mountPoint: 'OtherCommittee', groups: ['ou-k1-other'] }])
      const r = await subsystem(nc).ensureResource(unit, { parentKeycloakGroupId: null }, null)
      expect(nc.folders).toHaveLength(1) // createGroupFolder called exactly once
      expect(r.externalId).toContain('77')
    })

    it("does not adopt another unit's folder of the same name (its group is not ours): creates its own", async () => {
      const nc = fakeNc([{ id: 42, mountPoint: 'Vorstand', groups: ['ou-other'] }])
      const r = await subsystem(nc).ensureResource(unit, { parentKeycloakGroupId: null }, null)
      expect(nc.folders).toEqual([MP])
      expect(r.externalId).toBe('77:ou-k1-abc')
    })

    it('adopts the LOWEST id when two folders share the mountpoint and warns', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const nc = fakeNc([
        { id: 10, mountPoint: MP, groups: ['ou-k1-abc'] },
        { id: 3, mountPoint: MP, groups: ['ou-k1-abc'] }
      ])
      const r = await subsystem(nc).ensureResource(unit, { parentKeycloakGroupId: null }, null)
      expect(nc.folders).toHaveLength(0) // createGroupFolder NOT called
      expect(r.externalId).toContain('3') // lowest id adopted
      expect(warnSpy).toHaveBeenCalled()
    })
  })

  describe('an adopted folder already carries the unit group', () => {
    const adopted = (bits: number) => fakeNc([{ id: 42, mountPoint: MP, groups: ['ou-k1-abc'], groupPermissions: { 'ou-k1-abc': bits } }])

    it('is taken up without adding the group a second time', async () => {
      const nc = adopted(31)
      const r = await subsystem(nc).ensureResource(unit, { parentKeycloakGroupId: null }, null)
      expect(r.externalId).toBe('42:ou-k1-abc')
      expect(nc.grants).toEqual([])
      expect(nc.permissionSets).toEqual([])
    })

    it('gets its permissions set when Nextcloud reports none', async () => {
      const nc = adopted(0)
      await subsystem(nc).ensureResource(unit, { parentKeycloakGroupId: null }, null)
      expect(nc.permissionSets).toEqual([[42, 'ou-k1-abc', 31]])
      expect(nc.grants).toEqual([])
    })

    it('keeps any other permissions it was given', async () => {
      const nc = adopted(1)
      const r = await subsystem(nc).ensureResource(unit, { parentKeycloakGroupId: null }, null)
      expect(r.externalId).toBe('42:ou-k1-abc')
      expect(nc.permissionSets).toEqual([])
      expect((await nc.listGroupFolders())[0].groupPermissions).toEqual({ 'ou-k1-abc': 1 })
    })
  })

  describe("a folder taken up without its recorded id holds nobody who has no place in the unit", () => {
    const adoptable = () => {
      const nc = fakeNc([{ id: 42, mountPoint: MP, groups: ['ou-k1-abc'] }])
      nc.inGroup.set('ou-k1-abc', new Set(['m1', 'gone']))
      return nc
    }
    /** The context as the orchestrator builds it: who may be let in, and who may stay. */
    const placing = (add: string[], keep: string[] = add) => ({ parentKeycloakGroupId: null, unitPeople: async () => ({ add, keep }) })
    const inGroup = async (nc: ReturnType<typeof fakeNc>) => (await nc.listGroupMembers('ou-k1-abc')).sort()

    it('whoever is in the group and has no place in the unit is out after the pass', async () => {
      const nc = adoptable()
      const sub = subsystem(nc)
      const { externalId } = await sub.ensureResource(unit, placing(['m1', 'm2']), null)
      await sub.reconcileMembers(externalId, ['m1', 'm2'])
      expect(await inGroup(nc)).toEqual(['m1', 'm2'])
    })

    it('members are let in before anybody is taken out, and a member is never taken out', async () => {
      const nc = adoptable()
      const before: string[][] = []
      const remove = nc.removeUserFromGroup.bind(nc)
      const removed: string[] = []
      nc.removeUserFromGroup = async (u: string, g: string) => { before.push(await inGroup(nc)); removed.push(u); await remove(u, g) }
      await subsystem(nc).ensureResource(unit, placing(['m1', 'm2']), null)
      expect(before).toEqual([['gone', 'm1', 'm2']])
      expect(removed).toEqual(['gone'])
    })

    it('leaves a person who may stay without letting them in anew', async () => {
      const nc = adoptable()
      nc.inGroup.get('ou-k1-abc')!.add('holder')
      await subsystem(nc).ensureResource(unit, placing(['m1'], ['m1', 'holder']), null)
      expect(await inGroup(nc)).toEqual(['holder', 'm1'])
      expect(nc.provisioned.map((p) => p.userId)).toEqual(['m1'])
    })

    it('one member who cannot be read keeps nobody else out, and nobody stays who does not belong', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined)
      const nc = adoptable()
      const kc = fakeKc()
      const read = kc.getUser
      kc.getUser = async (id: string) => {
        if (id === 'unreadable') throw new Error('keycloak: no such user')
        return read(id)
      }
      const sub = subsystem(nc, kc)
      const { externalId } = await sub.ensureResource(unit, placing(['unreadable', 'm1', 'm2']), null)
      await expect(sub.reconcileMembers(externalId, ['unreadable', 'm1', 'm2'])).rejects.toThrow('no such user')
      expect(await inGroup(nc)).toEqual(['m1', 'm2'])
    })

    it('a removal Nextcloud does not carry out fails the pass with the members still in, and the repeat finishes it', async () => {
      const nc = adoptable()
      nc.stuck.add('gone')
      const sub = subsystem(nc)
      await expect(sub.ensureResource(unit, placing(['m1', 'm2']), null)).rejects.toThrow('still in the group')
      expect(await inGroup(nc)).toEqual(['gone', 'm1', 'm2'])
      expect(nc.permissionSets).toEqual([])
      nc.stuck.clear()
      await expect(sub.ensureResource(unit, placing(['m1', 'm2']), null)).resolves.toMatchObject({ externalId: '42:ou-k1-abc' })
      expect(await inGroup(nc)).toEqual(['m1', 'm2'])
    })

    it('takes nobody out and fails the pass when who belongs cannot be read', async () => {
      const nc = adoptable()
      const unreadable = { parentKeycloakGroupId: null, unitPeople: async () => { throw new Error('roster unreadable') } }
      await expect(subsystem(nc).ensureResource(unit, unreadable, null)).rejects.toThrow('roster unreadable')
      await expect(subsystem(nc).ensureResource(unit, { parentKeycloakGroupId: null }, null)).rejects.toThrow('who belongs')
      expect(await inGroup(nc)).toEqual(['gone', 'm1'])
    })

    it('a folder the ledger records keeps its group as it is: the member sync and the removals look after it', async () => {
      const nc = adoptable()
      await subsystem(nc).ensureResource(unit, placing(['m2']), '42:ou-k1-abc')
      expect(await inGroup(nc)).toEqual(['gone', 'm1'])
    })

    it('a new folder made on a group that was left behind takes out who has no place in the unit', async () => {
      const nc = fakeNc()
      nc.inGroup.set('ou-k1-abc', new Set(['gone']))
      let inGroupWhenGranted: string[] = []
      nc.onGrant = () => { inGroupWhenGranted = [...nc.inGroup.get('ou-k1-abc')!] }
      await subsystem(nc).ensureResource(unit, placing(['m1']), null)
      expect(nc.folders).toEqual([MP])
      expect(inGroupWhenGranted).toEqual(['m1'])
    })
  })

  describe('a folder whose group grant failed is reused on retry', () => {
    /** Stands in for the orchestrator: one ledger row, its external id passed back as `existing`,
     *  and the recorder the orchestrator hands to the adapter. */
    function ledgerRow() {
      const row = { externalId: null as string | null }
      const ctx = {
        parentKeycloakGroupId: null,
        recordExternalId: async (id: string) => { row.externalId = id }
      }
      return { row, ctx }
    }

    it('two runs after a refused grant create exactly ONE folder, and the second run grants it', async () => {
      const nc = fakeNc()
      const { row, ctx } = ledgerRow()
      let recordedWhenGrantStarted: string | null = null
      nc.onGrant = () => { recordedWhenGrantStarted = row.externalId }
      nc.failGrants = 1
      const sub = subsystem(nc)

      await expect(sub.ensureResource(unit, ctx, row.externalId)).rejects.toThrow('add group refused')
      expect(nc.folders).toEqual([MP])
      expect(recordedWhenGrantStarted).toBe('77:ou-k1-abc') // recorded BEFORE the grant was attempted
      expect(row.externalId).toBe('77:ou-k1-abc') // and it survived the failure

      const r = await sub.ensureResource(unit, ctx, row.externalId)
      expect(nc.folders).toEqual([MP]) // still exactly one folder
      expect(nc.grants).toEqual([[77, 'ou-k1-abc']])
      expect(r.externalId).toBe('77:ou-k1-abc')
    })

    it('does not create another folder on each of several refused grants', async () => {
      const nc = fakeNc()
      const { row, ctx } = ledgerRow()
      nc.failGrants = 3
      const sub = subsystem(nc)
      await expect(sub.ensureResource(unit, ctx, row.externalId)).rejects.toThrow('add group refused')
      await expect(sub.ensureResource(unit, ctx, row.externalId)).rejects.toThrow('add group refused')
      await expect(sub.ensureResource(unit, ctx, row.externalId)).rejects.toThrow('add group refused')
      const r = await sub.ensureResource(unit, ctx, row.externalId)
      expect(nc.folders).toHaveLength(1)
      expect(r.externalId).toBe('77:ou-k1-abc')
    })

    it('creates a new folder when the recorded one no longer exists (and records the new id)', async () => {
      const nc = fakeNc([{ id: 5, mountPoint: 'Anderes', groups: ['ou-other'] }])
      const { row, ctx } = ledgerRow()
      row.externalId = '41:ou-abc' // no folder 41 in Nextcloud
      const r = await subsystem(nc).ensureResource(unit, ctx, row.externalId)
      expect(nc.folders).toEqual([MP])
      expect(r.externalId).toBe('77:ou-k1-abc')
      expect(row.externalId).toBe('77:ou-k1-abc')
      expect(nc.grants).toEqual([[77, 'ou-k1-abc']])
    })

    it('creates a new folder when the recorded one is gone and Nextcloud reads an empty folder list', async () => {
      const nc = fakeNc([])
      const { row, ctx } = ledgerRow()
      row.externalId = '41:ou-abc'
      const r = await subsystem(nc).ensureResource(unit, ctx, row.externalId)
      expect(nc.folders).toEqual([MP])
      expect(r.externalId).toBe('77:ou-k1-abc')
      expect(row.externalId).toBe('77:ou-k1-abc')
      expect(nc.grants).toEqual([[77, 'ou-k1-abc']])
    })

    it('makes nothing and keeps the recorded id when the folder list cannot be read (real client, failure envelope)', async () => {
      const nc = fakeNc([{ id: 41, mountPoint: 'Vorstand', groups: ['ou-abc'] }])
      const { row, ctx } = ledgerRow()
      row.externalId = '41:ou-abc'
      const failure = { ocs: { meta: { status: 'failure', statuscode: 997, message: 'Not authorised' }, data: null } }
      vi.stubGlobal('fetch', (async () => new Response(JSON.stringify(failure), { status: 200 })) as unknown as typeof fetch)
      const real = new NextcloudClient('http://nc', 'admin', 'pw')
      nc.listGroupFolders = () => real.listGroupFolders() as never
      await expect(subsystem(nc).ensureResource(unit, ctx, row.externalId)).rejects.toThrow('997')
      expect(nc.folders).toEqual([])
      expect(nc.grants).toEqual([])
      expect(nc.deleted).toEqual([])
      expect(row.externalId).toBe('41:ou-abc')
    })

    it('keeps a recorded folder that already carries the unit group, without granting again', async () => {
      const nc = fakeNc([{ id: 41, mountPoint: 'Vorstand', groups: ['ou-abc'] }])
      const { row, ctx } = ledgerRow()
      row.externalId = '41:ou-abc'
      const r = await subsystem(nc).ensureResource(unit, ctx, row.externalId)
      expect(r.externalId).toBe('41:ou-abc')
      expect(nc.folders).toHaveLength(0)
      expect(nc.grants).toHaveLength(0)
    })

    it('a grant that added the group but could not set its permissions is finished on the retry, on the same folder', async () => {
      const nc = fakeNc()
      nc.failPermissionStep = 1
      const { row, ctx } = ledgerRow()
      const sub = subsystem(nc)

      await expect(sub.ensureResource(unit, ctx, row.externalId)).rejects.toThrow('set permissions refused')
      expect(row.externalId).toBe('77:ou-k1-abc')

      const r = await sub.ensureResource(unit, ctx, row.externalId)
      expect(r.externalId).toBe('77:ou-k1-abc')
      expect(nc.folders).toEqual([MP]) // still exactly one folder
      expect(nc.grants).toHaveLength(1) // the group is not added a second time
      expect(nc.permissionSets).toEqual([[77, 'ou-k1-abc', 31]])
    })

    it('leaves the permissions alone when Nextcloud already reports them as set', async () => {
      const nc = fakeNc([{ id: 41, mountPoint: 'Vorstand', groups: ['ou-abc'], groupPermissions: { 'ou-abc': 31 } }])
      const { row, ctx } = ledgerRow()
      row.externalId = '41:ou-abc'
      await subsystem(nc).ensureResource(unit, ctx, row.externalId)
      expect(nc.permissionSets).toHaveLength(0)
      expect(nc.grants).toHaveLength(0)
    })

    it('leaves permissions an operator lowered alone: a recorded folder with the unit group and other bits is not reset', async () => {
      const nc = fakeNc([{ id: 41, mountPoint: 'Vorstand', groups: ['ou-abc'], groupPermissions: { 'ou-abc': 1 } }])
      const { row, ctx } = ledgerRow()
      row.externalId = '41:ou-abc'
      const r = await subsystem(nc).ensureResource(unit, ctx, row.externalId)
      expect(r.externalId).toBe('41:ou-abc')
      expect(nc.permissionSets).toHaveLength(0)
      expect(nc.grants).toHaveLength(0)
    })

    it('finishes a recorded group-less folder whatever it is called: the ledger names it, so it belongs to this unit', async () => {
      const nc = fakeNc([{ id: 41, mountPoint: 'Fremd', groups: [] }, { id: 5, mountPoint: 'X', groups: ['ou-x'] }])
      const { row, ctx } = ledgerRow()
      row.externalId = '41:ou-abc'
      const r = await subsystem(nc).ensureResource(unit, ctx, row.externalId)
      expect(nc.folders).toEqual([]) // no second folder
      expect(r.externalId).toBe('41:ou-abc')
      expect(nc.grants).toEqual([[41, 'ou-abc']])
    })

    it('does not adopt a recorded folder that carries only another group: it makes its own', async () => {
      const nc = fakeNc([{ id: 41, mountPoint: 'Vorstand', groups: ['ou-other'] }])
      const { row, ctx } = ledgerRow()
      row.externalId = '41:ou-abc'
      const r = await subsystem(nc).ensureResource(unit, ctx, row.externalId)
      expect(nc.folders).toEqual([MP])
      expect(r.externalId).toBe('77:ou-k1-abc')
      expect(nc.grants).toEqual([[77, 'ou-k1-abc']]) // the other group's folder was not granted
    })

    it('never adopts a folder by name alone: a same-name folder without any group is not reused when nothing is recorded', async () => {
      const nc = fakeNc([{ id: 42, mountPoint: 'Vorstand', groups: [] }])
      const r = await subsystem(nc).ensureResource(unit, { parentKeycloakGroupId: null }, null)
      expect(nc.folders).toEqual([MP])
      expect(r.externalId).toBe('77:ou-k1-abc')
      expect(nc.grants).toEqual([[77, 'ou-k1-abc']])
    })

    it('removes the folder it just made when the id cannot be recorded, so none is left behind', async () => {
      const nc = fakeNc()
      const ctx = { parentKeycloakGroupId: null, recordExternalId: async () => { throw new Error('ledger unavailable') } }
      await expect(subsystem(nc).ensureResource(unit, ctx, null)).rejects.toThrow('ledger unavailable')
      expect(nc.deleted).toEqual([77])
      expect(nc.grants).toHaveLength(0)
    })

    it('when even taking that folder away fails, the failure is logged once with the unit and folder ids, and the original error is still the one thrown', async () => {
      const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
      const nc = fakeNc()
      nc.deleteGroupFolder = (async () => { throw new Error('delete refused') }) as never
      const ctx = { parentKeycloakGroupId: null, recordExternalId: async () => { throw new Error('ledger unavailable') } }
      await expect(subsystem(nc).ensureResource(unit, ctx, null)).rejects.toThrow('ledger unavailable')
      expect(log).toHaveBeenCalledTimes(1)
      const line = JSON.stringify(log.mock.calls[0])
      expect(line).toContain('abc')
      expect(line).toContain('77')
      expect(line).not.toContain('Vorstand')
      log.mockRestore()
    })

    it('a first attempt that succeeds records the folder once and grants it (unchanged result)', async () => {
      const nc = fakeNc()
      const { row, ctx } = ledgerRow()
      const r = await subsystem(nc).ensureResource(unit, ctx, row.externalId)
      expect(r.externalId).toBe('77:ou-k1-abc')
      expect(nc.folders).toHaveLength(1)
      expect(nc.grants).toEqual([[77, 'ou-k1-abc']])
    })
  })

  it('addMember pre-provisions the OIDC account before adding it to the group', async () => {
    const nc = fakeNc()
    await subsystem(nc).addMember('77:ou-k1-abc', 'uuid-1')
    expect(nc.provisioned).toEqual([
      { providerId: 1, userId: 'uuid-1', displayName: 'Max Muster', email: 'uuid-1@stura.de' }
    ])
    expect(nc.membership).toEqual([['uuid-1', 'ou-k1-abc']])
    // the account must exist before the group-add, or the OCS call 404s
    expect(nc.callOrder).toEqual(['provision', 'addToGroup'])
  })

  it('reconcileMembers provisions and group-adds every desired user', async () => {
    const nc = fakeNc()
    await subsystem(nc).reconcileMembers('77:ou-k1-abc', ['uuid-1', 'uuid-2'])
    expect(nc.provisioned.map((p) => p.userId)).toEqual(['uuid-1', 'uuid-2'])
    expect(nc.membership).toEqual([['uuid-1', 'ou-k1-abc'], ['uuid-2', 'ou-k1-abc']])
  })

  it('listMembers answers who is in the group the row records, and fails where that cannot be read', async () => {
    const nc = fakeNc()
    nc.inGroup.set('ou-k1-abc', new Set(['uuid-1', 'uuid-2']))
    await expect(subsystem(nc).listMembers!('77:ou-k1-abc')).resolves.toEqual(['uuid-1', 'uuid-2'])
    nc.listGroupMembers = async () => { throw new Error('Nextcloud group members: no answer') }
    await expect(subsystem(nc).listMembers!('77:ou-k1-abc')).rejects.toThrow('no answer')
  })

  it('logs every person who could not be added, without an account id, and throws the first failure', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const nc = fakeNc()
    const add = nc.addUserToGroup.bind(nc)
    nc.addUserToGroup = async (u: string, g: string) => {
      if (u === 'uuid-1') throw new NextcloudResponseError({ method: 'POST', path: '/users/uuid-1/groups', status: 500, contentType: null, bodySnippet: 'uuid-1' })
      // an error of another service may quote the account in its text
      if (u === 'uuid-3') throw new TypeError('no answer for /users/uuid-3, uuid-3 unknown')
      await add(u, g)
    }
    await expect(subsystem(nc).reconcileMembers('77:ou-k1-abc', ['uuid-1', 'uuid-2', 'uuid-3'])).rejects.toThrow('500')
    expect(nc.membership).toEqual([['uuid-2', 'ou-k1-abc']])
    const line = '[nextcloud] group folder 77: adding an account to its group failed'
    expect(log.mock.calls).toEqual([
      [line, { error: 'NextcloudResponseError', status: 500 }],
      [line, { error: 'TypeError', message: 'no answer for /users/<account>, <account> unknown' }],
    ])
  })

  describe('one Nextcloud shared by several customers (per-customer namespace)', () => {
    const ctx = { parentKeycloakGroupId: null }

    it('two customers with a unit of the same name BOTH get a folder; the shown name stays the plain one', async () => {
      const nc = fakeNc()
      const a = await subsystem(nc, fakeKc(), 1, 'ka').ensureResource(unit, ctx, null)
      const b = await subsystem(nc, fakeKc(), 1, 'kb').ensureResource({ ...unit, id: 'def' }, ctx, null)
      expect(a.externalId).toBe('77:ou-ka-abc')
      expect(b.externalId).toBe('78:ou-kb-def')
      expect(nc.folders).toEqual([mp('ka'), mp('kb', { id: 'def', name: unit.name })])
      expect(unit.name).toBe('Vorstand') // the unit keeps its plain name; only the Nextcloud mount point carries the key
    })

    it('two customers whose units carry the same id still get separate groups and folders', async () => {
      const nc = fakeNc()
      const a = await subsystem(nc, fakeKc(), 1, 'ka').ensureResource(unit, ctx, null)
      const b = await subsystem(nc, fakeKc(), 1, 'kb').ensureResource(unit, ctx, null)
      expect(a.externalId).not.toBe(b.externalId)
      expect([...nc.groups].sort()).toEqual(['ou-ka-abc', 'ou-kb-abc'])
      expect(nc.grants).toEqual([[77, 'ou-ka-abc'], [78, 'ou-kb-abc']])
    })

    it("customer B never adopts customer A's folder of the same unit name, however it is named", async () => {
      const nc = fakeNc([
        { id: 12, mountPoint: mp('ka'), groups: ['ou-ka-abc'] },
        { id: 13, mountPoint: 'Vorstand', groups: ['ou-abc'] }, // an earlier, plain-named folder of another customer
      ])
      const r = await subsystem(nc, fakeKc(), 1, 'kb').ensureResource(unit, ctx, null)
      expect(r.externalId).toBe('77:ou-kb-abc')
      expect(nc.folders).toEqual([mp('kb')])
      expect(nc.grants).toEqual([[77, 'ou-kb-abc']]) // neither folder of A was granted to B's group
    })

    it('a customer finds its own folder again by the namespaced mount point and its own group', async () => {
      const nc = fakeNc([{ id: 12, mountPoint: mp('ka'), groups: ['ou-ka-abc'] }])
      const r = await subsystem(nc, fakeKc(), 1, 'ka').ensureResource(unit, ctx, null)
      expect(r.externalId).toBe('12:ou-ka-abc')
      expect(nc.folders).toHaveLength(0)
    })
  })

  describe('a folder made before the namespace existed (plain mount point, plain group)', () => {
    const ctx = { parentKeycloakGroupId: null }

    it('is kept as recorded: no second folder, no new group, nothing moved by a provisioning pass', async () => {
      const nc = fakeNc([{ id: 12, mountPoint: 'Vorstand', groups: ['ou-abc'], groupPermissions: { 'ou-abc': 31 } }])
      const r = await subsystem(nc).ensureResource(unit, ctx, '12:ou-abc')
      expect(r.externalId).toBe('12:ou-abc')
      expect(nc.folders).toHaveLength(0)
      expect(nc.groups.size).toBe(0)
      expect(nc.grants).toHaveLength(0)
      expect(nc.deleted).toHaveLength(0)
    })

    it('a half-made one (plain name, no group yet) is granted its RECORDED group', async () => {
      const nc = fakeNc([{ id: 12, mountPoint: 'Vorstand', groups: [] }])
      const r = await subsystem(nc).ensureResource(unit, ctx, '12:ou-abc')
      expect(r.externalId).toBe('12:ou-abc')
      expect(nc.grants).toEqual([[12, 'ou-abc']])
      expect(nc.folders).toHaveLength(0)
    })

    it('members are added to and removed from the recorded group, not a recomputed one', async () => {
      const nc = fakeNc()
      const removed: Array<[string, string]> = []
      nc.removeUserFromGroup = (async (u: string, g: string) => { removed.push([u, g]) }) as never
      await subsystem(nc).addMember('12:ou-abc', 'uuid-1')
      await subsystem(nc).removeMember('12:ou-abc', 'uuid-1')
      expect(nc.membership).toEqual([['uuid-1', 'ou-abc']])
      expect(removed).toEqual([['uuid-1', 'ou-abc']])
    })
  })
})

// A unit that is renamed keeps its folder: the folder is found by the id the ledger records (or by the
// unit's own group when the row is lost), never by the unit's current name, and its mount point follows
// the name. Two units of one customer never ask for the same mount point.
describe('a renamed unit (the folder is bound by id; the mount point follows the name)', () => {
  const ctx = { parentKeycloakGroupId: null }
  const renamed: OrgUnit = { ...unit, name: 'Präsidium' }
  const renamedMp = mp('k1', renamed)

  it('renames the recorded folder to the new name: same folder id, no second folder, groups untouched', async () => {
    const nc = fakeNc([{ id: 77, mountPoint: MP, groups: ['ou-k1-abc'], groupPermissions: { 'ou-k1-abc': 31 } }])
    const r = await subsystem(nc).ensureResource(renamed, ctx, '77:ou-k1-abc')
    expect(r.externalId).toBe('77:ou-k1-abc')
    expect(nc.renames).toEqual([[77, renamedMp]])
    expect(nc.folders).toHaveLength(0)
    expect(nc.grants).toHaveLength(0)
    expect((await nc.listGroupFolders())[0].mountPoint).toBe(renamedMp)
  })

  it('does nothing to a folder whose mount point is already the computed one', async () => {
    const nc = fakeNc([{ id: 77, mountPoint: MP, groups: ['ou-k1-abc'], groupPermissions: { 'ou-k1-abc': 31 } }])
    await subsystem(nc).ensureResource(unit, ctx, '77:ou-k1-abc')
    expect(nc.renames).toHaveLength(0)
  })

  it('a refused rename does not fail the pass: it is reported as unfinished (the ledger retries it), logged with the unit id only, and the next pass heals it on the same folder', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const nc = fakeNc([{ id: 77, mountPoint: MP, groups: ['ou-k1-abc'], groupPermissions: { 'ou-k1-abc': 31 } }])
    nc.failRenames = 1
    const sub = subsystem(nc)
    const first = await sub.ensureResource(renamed, ctx, '77:ou-k1-abc')
    expect(first).toMatchObject({ externalId: '77:ou-k1-abc', unfinished: expect.stringContaining('could not be renamed') })
    expect(nc.folders).toHaveLength(0)
    expect(log).toHaveBeenCalledTimes(1)
    const line = JSON.stringify(log.mock.calls[0])
    expect(line).toContain('abc')
    expect(line).not.toContain('Präsidium')
    expect(line).not.toContain('Vorstand')
    const second = await sub.ensureResource(renamed, ctx, '77:ou-k1-abc')
    expect(second).toEqual({ externalId: '77:ou-k1-abc' })
    expect(nc.renames).toEqual([[77, renamedMp]])
  })

  it('logs what failed as a sanitised descriptor: the error name, the status of a Nextcloud answer, never its text or path', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const dav = '/remote.php/dav/files/3f0c9c1e-6a53-4f6e-9a3b-2f4a1c7d8e90/Vorstand'
    const refuse = async (err: Error) => {
      const nc = fakeNc([{ id: 77, mountPoint: MP, groups: ['ou-k1-abc'], groupPermissions: { 'ou-k1-abc': 31 } }])
      nc.renameGroupFolder = (async () => { throw err }) as never
      log.mockClear()
      await subsystem(nc).ensureResource(renamed, ctx, '77:ou-k1-abc')
      expect(log).toHaveBeenCalledTimes(1)
      return JSON.stringify(log.mock.calls[0])
    }
    // a Nextcloud answer: its name and status, not the DAV path in its text nor its body
    const answered = await refuse(new NextcloudResponseError({ method: 'MOVE', path: dav, status: 412, contentType: null, bodySnippet: 'Vorstand secret body' }))
    expect(answered).toContain('NextcloudResponseError')
    expect(answered).toContain('412')
    expect(answered).toContain('abc')
    for (const leaked of ['3f0c9c1e', 'remote.php', 'secret body', 'Vorstand', 'Präsidium']) expect(answered).not.toContain(leaked)
    // a bug of ours (not an answer of Nextcloud): its name shows what kind it is
    const bug = await refuse(new TypeError('nc.rename is not a function'))
    expect(bug).toContain('TypeError')
    expect(bug).toContain('abc')
    expect(bug).not.toContain('Präsidium')
  })

  it('the error of a rename that did not take effect names no mount point (that is the unit name)', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const nc = fakeNc([{ id: 77, mountPoint: MP, groups: ['ou-k1-abc'], groupPermissions: { 'ou-k1-abc': 31 } }])
    nc.renameGroupFolder = (async () => undefined) as never
    await subsystem(nc).ensureResource(renamed, ctx, '77:ou-k1-abc')
    const line = JSON.stringify(log.mock.calls[0])
    expect(line).not.toContain('Präsidium')
    expect(line).not.toContain('Vorstand')
  })

  it('a rename Nextcloud accepted but did not carry out is reported as unfinished, never as done', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const nc = fakeNc([{ id: 77, mountPoint: MP, groups: ['ou-k1-abc'], groupPermissions: { 'ou-k1-abc': 31 } }])
    nc.renameGroupFolder = (async () => undefined) as never // accepted, but the folder keeps its name
    const r = await subsystem(nc).ensureResource(renamed, ctx, '77:ou-k1-abc')
    expect(r.unfinished).toBeDefined()
  })

  it('the refusal is reported the same way where the folder is finished or adopted: the grant stays done', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    // a folder made by an attempt that stopped before the grant, then renamed: finished here, rename refused
    const finish = fakeNc([{ id: 77, mountPoint: MP, groups: [] }])
    finish.failRenames = 1
    const done = await subsystem(finish).ensureResource(renamed, ctx, '77:ou-k1-abc')
    expect(done.externalId).toBe('77:ou-k1-abc')
    expect(done.unfinished).toBeDefined()
    expect(finish.grants).toEqual([[77, 'ou-k1-abc']])
    // the folder is found by the unit's group (the ledger row is lost): adopted, rename refused
    const adopt = fakeNc([{ id: 70, mountPoint: MP, groups: ['ou-k1-abc'], groupPermissions: { 'ou-k1-abc': 31 } }])
    adopt.failRenames = 1
    const adopted = await subsystem(adopt).ensureResource(renamed, ctx, null)
    expect(adopted.externalId).toBe('70:ou-k1-abc')
    expect(adopted.unfinished).toBeDefined()
  })

  it('a name another unit held before it was renamed is free for a new unit: both units get a folder', async () => {
    // unit A (abc) was renamed to "Präsidium" but its folder still carries the old mount point
    const nc = fakeNc([{ id: 70, mountPoint: MP, groups: ['ou-k1-abc'], groupPermissions: { 'ou-k1-abc': 31 } }])
    const second: OrgUnit = { ...unit, id: 'def', name: 'Vorstand' }
    const made = await subsystem(nc).ensureResource(second, ctx, null)
    expect(made.externalId).toBe('77:ou-k1-def')
    expect(nc.folders).toEqual([mp('k1', second)])
    expect(mp('k1', second)).not.toBe(MP)
    // and A's rename still goes through afterwards
    const a = await subsystem(nc).ensureResource(renamed, ctx, '70:ou-k1-abc')
    expect(a.externalId).toBe('70:ou-k1-abc')
    expect((await nc.listGroupFolders()).map((f) => f.mountPoint).sort()).toEqual([mp('k1', second), renamedMp].sort())
  })

  it('two units of one customer with the same name each get a folder', async () => {
    const nc = fakeNc()
    const other: OrgUnit = { ...unit, id: 'def' }
    const a = await subsystem(nc).ensureResource(unit, ctx, null)
    const b = await subsystem(nc).ensureResource(other, ctx, null)
    expect(a.externalId).toBe('77:ou-k1-abc')
    expect(b.externalId).toBe('78:ou-k1-def')
  })

  it('two customers with the same unit name stay separate through a rename', async () => {
    const nc = fakeNc([
      { id: 77, mountPoint: mp('ka'), groups: ['ou-ka-abc'], groupPermissions: { 'ou-ka-abc': 31 } },
      { id: 78, mountPoint: mp('kb'), groups: ['ou-kb-abc'], groupPermissions: { 'ou-kb-abc': 31 } },
    ])
    await subsystem(nc, fakeKc(), 1, 'ka').ensureResource(renamed, ctx, '77:ou-ka-abc')
    expect(nc.renames).toEqual([[77, mp('ka', renamed)]])
    expect((await nc.listGroupFolders()).find((f) => f.id === 78)?.mountPoint).toBe(mp('kb')) // B untouched
  })

  it('finishes a half-made folder after a rename: it is granted and renamed, no second folder is made', async () => {
    const nc = fakeNc([{ id: 77, mountPoint: MP, groups: [] }])
    const r = await subsystem(nc).ensureResource(renamed, ctx, '77:ou-k1-abc')
    expect(r.externalId).toBe('77:ou-k1-abc')
    expect(nc.folders).toHaveLength(0)
    expect(nc.grants).toEqual([[77, 'ou-k1-abc']])
    expect(nc.renames).toEqual([[77, renamedMp]])
  })

  it("with the ledger row lost, adopts the folder by the unit's own group after a rename, and renames it", async () => {
    const nc = fakeNc([{ id: 77, mountPoint: MP, groups: ['ou-k1-abc'], groupPermissions: { 'ou-k1-abc': 31 } }])
    const r = await subsystem(nc).ensureResource(renamed, ctx, null)
    expect(r.externalId).toBe('77:ou-k1-abc')
    expect(nc.folders).toHaveLength(0) // no new empty folder with the same group
    expect(nc.renames).toEqual([[77, renamedMp]])
  })

  it('with the ledger row lost, never adopts a folder by the name of the unit alone', async () => {
    const nc = fakeNc([{ id: 76, mountPoint: MP, groups: [] }])
    const other = { ...unit, name: 'Präsidium (anders)' }
    const r = await subsystem(nc).ensureResource(other, ctx, null)
    expect(r.externalId).toBe('77:ou-k1-abc')
    expect(nc.folders).toEqual([mp('k1', other)])
  })

  it("never renames or finishes a folder that carries another customer's key", async () => {
    const foreign = 'Vorstand (f6ddcbee9b-0a1b2c3d)'
    const nc = fakeNc([{ id: 41, mountPoint: foreign, groups: [] }])
    const r = await subsystem(nc).ensureResource(renamed, ctx, '41:ou-k1-abc')
    expect(nc.renames).toHaveLength(0)
    expect(nc.grants).not.toContainEqual([41, 'ou-k1-abc'])
    expect(r.externalId).toBe('77:ou-k1-abc') // made its own
  })

  it('leaves a folder made by the first namespace release (" (<key>)") alone while its unit keeps its name: a provisioning pass is no data move', async () => {
    const nc = fakeNc([{ id: 77, mountPoint: 'Vorstand (k1)', groups: ['ou-k1-abc'], groupPermissions: { 'ou-k1-abc': 31 } }])
    await subsystem(nc).ensureResource(unit, ctx, '77:ou-k1-abc')
    expect(nc.renames).toHaveLength(0)
    // a half-made one and one found by its group are left the same way
    const half = fakeNc([{ id: 77, mountPoint: 'Vorstand (k1)', groups: [] }])
    await subsystem(half).ensureResource(unit, ctx, '77:ou-k1-abc')
    expect(half.renames).toHaveLength(0)
    expect(half.grants).toEqual([[77, 'ou-k1-abc']])
    const lost = fakeNc([{ id: 77, mountPoint: 'Vorstand (k1)', groups: ['ou-k1-abc'], groupPermissions: { 'ou-k1-abc': 31 } }])
    await subsystem(lost).ensureResource(unit, ctx, null)
    expect(lost.renames).toHaveLength(0)
    expect(lost.folders).toHaveLength(0)
  })

  it('renames a folder made by the first namespace release to the current form once its unit is renamed, found by id', async () => {
    const nc = fakeNc([{ id: 77, mountPoint: 'Vorstand (k1)', groups: ['ou-k1-abc'], groupPermissions: { 'ou-k1-abc': 31 } }])
    await subsystem(nc).ensureResource(renamed, ctx, '77:ou-k1-abc')
    expect(nc.renames).toEqual([[77, renamedMp]])
  })

  it('a unit name with leading or trailing blanks: the mount point is the trimmed form Nextcloud stores, so a finished folder is never renamed or failed over it', async () => {
    const spaced = { ...unit, name: ' Vorstand ' }
    const nc = fakeNc([{ id: 77, mountPoint: MP, groups: ['ou-k1-abc'], groupPermissions: { 'ou-k1-abc': 31 } }])
    const r = await subsystem(nc).ensureResource(spaced, ctx, '77:ou-k1-abc')
    expect(r.externalId).toBe('77:ou-k1-abc')
    expect(nc.renames).toHaveLength(0)
    // a first-release folder of that unit is not moved either
    const old = fakeNc([{ id: 78, mountPoint: 'Vorstand (k1)', groups: ['ou-k1-abc'], groupPermissions: { 'ou-k1-abc': 31 } }])
    await subsystem(old).ensureResource(spaced, ctx, '78:ou-k1-abc')
    expect(old.renames).toHaveLength(0)
    // a rename to such a name goes through and reads back
    const ren = fakeNc([{ id: 79, mountPoint: MP, groups: ['ou-k1-abc'], groupPermissions: { 'ou-k1-abc': 31 } }])
    await subsystem(ren).ensureResource({ ...unit, name: '  Präsidium' }, ctx, '79:ou-k1-abc')
    expect(ren.renames).toEqual([[79, renamedMp]])
  })

  it('leaves a folder from before the namespace (plain mount point) alone while the unit keeps its name: the operator script moves it', async () => {
    const nc = fakeNc([{ id: 12, mountPoint: 'Vorstand', groups: ['ou-abc'], groupPermissions: { 'ou-abc': 31 } }])
    await subsystem(nc).ensureResource(unit, ctx, '12:ou-abc')
    expect(nc.renames).toHaveLength(0)
  })

  it('a rename to a name the files address cannot carry ("%", a slash, a control character) leaves the folder under its reachable name', async () => {
    for (const name of ['Rate 50%', 'A/B', 'Zeile\nzwei', 'A\\B']) {
      const nc = fakeNc([{ id: 77, mountPoint: MP, groups: ['ou-k1-abc'], groupPermissions: { 'ou-k1-abc': 31 } }])
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      const r = await subsystem(nc).ensureResource({ ...unit, name }, ctx, '77:ou-k1-abc')
      expect(r.externalId).toBe('77:ou-k1-abc')
      expect(nc.renames).toHaveLength(0)
      expect(nc.folders).toHaveLength(0)
      expect(warn).toHaveBeenCalled()
      warn.mockRestore()
    }
  })

  // A unit name may end in ten hex digits in brackets ("Projekt (2024123456)"): that is a name, not another
  // customer's key. A folder is this unit's by the group the ledger records, whatever its mount point ends in.
  describe('a unit name that looks like a customer key suffix', () => {
    const numbered: OrgUnit = { ...unit, name: 'Projekt (2024123456)' }

    it('keeps a folder from before the namespace that the ledger names and that carries the recorded group', async () => {
      const nc = fakeNc([{ id: 12, mountPoint: 'Projekt (2024123456)', groups: ['ou-abc'], groupPermissions: { 'ou-abc': 31 } }])
      const r = await subsystem(nc).ensureResource(numbered, ctx, '12:ou-abc')
      expect(r.externalId).toBe('12:ou-abc')
      expect(nc.folders).toHaveLength(0)
      expect(nc.renames).toHaveLength(0)
      expect(nc.groups.size).toBe(0)
    })

    it('renames that folder when the unit is renamed: same folder id, recorded group', async () => {
      const nc = fakeNc([{ id: 12, mountPoint: 'Projekt (2024123456)', groups: ['ou-abc'], groupPermissions: { 'ou-abc': 31 } }])
      const r = await subsystem(nc).ensureResource({ ...unit, name: 'Projekt' }, ctx, '12:ou-abc')
      expect(r.externalId).toBe('12:ou-abc')
      expect(nc.renames).toEqual([[12, mp('k1', { id: unit.id, name: 'Projekt' })]])
      expect(nc.folders).toHaveLength(0)
    })

    it('finishes a half-made folder that bears the unit name as it is, no second folder', async () => {
      const nc = fakeNc([{ id: 12, mountPoint: 'Projekt (2024123456)', groups: [] }])
      const r = await subsystem(nc).ensureResource(numbered, ctx, '12:ou-abc')
      expect(r.externalId).toBe('12:ou-abc')
      expect(nc.grants).toEqual([[12, 'ou-abc']])
      expect(nc.folders).toHaveLength(0)
    })

    it("still never takes another customer's folder: bare key without the recorded group, and key with a unit fragment", async () => {
      const bare = fakeNc([{ id: 41, mountPoint: 'Vorstand (f6ddcbee9b)', groups: [] }])
      const a = await subsystem(bare).ensureResource(unit, ctx, '41:ou-k1-abc')
      expect(bare.grants).not.toContainEqual([41, 'ou-k1-abc'])
      expect(a.externalId).toBe('77:ou-k1-abc')
      const withGroup = fakeNc([{ id: 42, mountPoint: 'Vorstand (f6ddcbee9b-0a1b2c3d)', groups: ['ou-abc'] }])
      const b = await subsystem(withGroup).ensureResource(unit, ctx, '42:ou-abc')
      expect(b.externalId).toBe('77:ou-k1-abc')
    })
  })

  it('renames a plain-named folder once its unit has another name, keeping the recorded group', async () => {
    const nc = fakeNc([{ id: 12, mountPoint: 'Vorstand', groups: ['ou-abc'], groupPermissions: { 'ou-abc': 31 } }])
    const r = await subsystem(nc).ensureResource(renamed, ctx, '12:ou-abc')
    expect(r.externalId).toBe('12:ou-abc')
    expect(nc.renames).toEqual([[12, renamedMp]])
    expect(nc.groups.size).toBe(0)
  })
})

describe('the resource a row names', () => {
  it('is the folder: two units\' rows of one folder differ only in their group', () => {
    const sub = subsystem(fakeNc())
    expect(sub.resourceKey!('5:ou-a')).toBe('5')
    expect(sub.resourceKey!('5:ou-b')).toBe('5')
  })
})
