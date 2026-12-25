// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TenantContext } from '$lib/server/tenant/context'
import { runWithTenant } from '$lib/server/tenant/context'

// Where a unit's folder is and how its address is written. The folder is found by the folder id the
// provisioning ledger stores, never by the unit's name: on the one shared Nextcloud a name can belong to
// another customer's folder, and after a rename the mount point and the name differ for a while.
const h = vi.hoisted(() => ({
  units: [] as Array<{ id: string; name: string; wants_nextcloud_folder: boolean }>,
  ledger: new Map<string, string | null>(),
  folders: [] as Array<{ id: number; mountPoint: string; groups?: string[] }>,
  listFails: false,
  ledgerFails: false,
  listCalls: 0,
}))
vi.mock('$lib/server/governance/org-units-db', () => ({
  listOrgUnits: vi.fn(async () => h.units),
  getOrgUnit: vi.fn(async (id: string) => h.units.find((u) => u.id === id) ?? null),
}))
vi.mock('$lib/server/governance/provisioning/ledger', () => ({
  getResource: vi.fn(async (unitId: string) => {
    if (h.ledgerFails) throw new Error('database down')
    return h.ledger.has(unitId) ? { external_id: h.ledger.get(unitId) } : null
  }),
}))
vi.mock('./nextcloud-client', () => ({
  createNextcloudClient: () => ({
    listGroupFolders: async () => {
      h.listCalls++
      if (h.listFails) throw new Error('nextcloud down')
      return h.folders.map((f) => ({ ...f, groups: f.groups ?? [] }))
    },
  }),
}))

import {
  byMountPoint, createFolderLookup, currentAddress, findUnitFolder, isUnitFolderRoot, isUnitSegment, listUnitFolders,
  plainTopLevelNames, resolveAddress, resolveUrlPath, toAddressEntry,
} from './unit-folders'
import { tenantKey, unitFragment, unitMountPoint } from './namespace'

const TENANT = 'tenant-a'
const KEY = tenantKey(TENANT)
const U1 = '0192f0c4-1111-7000-8000-000000000001'
const U2 = '0192f0c4-1111-7000-8000-000000000002'
const inTenant = <T>(fn: () => T): T => runWithTenant({ id: TENANT, slug: TENANT } as unknown as TenantContext, fn)

function setup(units: Array<[string, string]>, folders: Array<[number, string, string | null]>) {
  h.units = units.map(([id, name]) => ({ id, name, wants_nextcloud_folder: true }))
  h.folders = folders.map(([id, mountPoint]) => ({ id, mountPoint }))
  for (const [id, , owner] of folders) if (owner) h.ledger.set(owner, `${id}:ou-${KEY}-${owner}`)
}

describe('unit folders', () => {
  beforeEach(() => {
    h.units = []
    h.ledger.clear()
    h.folders = []
    h.listFails = false
    h.ledgerFails = false
  })

  describe('listUnitFolders', () => {
    it('takes the mount point of the folder the ledger names, whatever it is called now (renamed, namespaced or from before the namespace)', async () => {
      setup([[U1, 'Präsidium'], [U2, 'Fachschaft']], [[12, unitMountPoint(KEY, 'Vorstand', U1), U1], [13, 'Fachschaft', null]])
      h.ledger.set(U2, '13:ou-' + U2)
      const folders = await listUnitFolders(h.units)
      expect(folders).toEqual([
        { unitId: U1, name: 'Präsidium', mountPoint: unitMountPoint(KEY, 'Vorstand', U1) },
        { unitId: U2, name: 'Fachschaft', mountPoint: 'Fachschaft' },
      ])
    })

    it("never resolves a folder by name: another customer's folder of the same name is not this unit's", async () => {
      setup([[U1, 'Vorstand']], [[12, 'Vorstand', null], [13, unitMountPoint(KEY, 'Vorstand', U1), U1]])
      expect((await listUnitFolders(h.units))[0].mountPoint).toBe(unitMountPoint(KEY, 'Vorstand', U1))
    })

    it('leaves a unit without a folder out (no ledger row, or the recorded folder is gone)', async () => {
      setup([[U1, 'A'], [U2, 'B']], [[12, 'A', null]])
      h.ledger.set(U2, '99:ou-x')
      expect(await listUnitFolders(h.units)).toEqual([])
    })

    it('a unit named like a key suffix keeps its folder: ten hex digits in brackets at the end of a name are no other customer', async () => {
      h.units = [{ id: U1, name: 'Projekt (2024123456)', wants_nextcloud_folder: true }]
      h.folders = [{ id: 12, mountPoint: 'Projekt (2024123456)', groups: ['ou-' + U1] }]
      h.ledger.set(U1, `12:ou-${U1}`)
      expect(await inTenant(() => listUnitFolders(h.units))).toEqual([{ unitId: U1, name: 'Projekt (2024123456)', mountPoint: 'Projekt (2024123456)' }])
      // the address of that unit resolves too, with no rename involved
      expect((await inTenant(() => resolveUrlPath(`${U1}/x`))).path).toBe('Projekt (2024123456)/x')
    })

    it("still leaves out a folder another customer's key marks, whatever the ledger row says", async () => {
      h.units = [{ id: U1, name: 'Vorstand', wants_nextcloud_folder: true }]
      h.folders = [{ id: 12, mountPoint: 'Vorstand (f6ddcbee9b-0a1b2c3d)', groups: [] }, { id: 13, mountPoint: 'Vorstand (f6ddcbee9b)', groups: [] }]
      h.ledger.set(U1, '12:ou-x')
      expect(await inTenant(() => listUnitFolders(h.units))).toEqual([])
      h.ledger.set(U1, '13:ou-x')
      expect(await inTenant(() => listUnitFolders(h.units))).toEqual([])
    })

    it('fails when Nextcloud or the ledger cannot answer: "no folders" is never read from an answer that was not given', async () => {
      setup([[U1, 'A']], [[12, 'A', U1]])
      h.listFails = true
      await expect(listUnitFolders(h.units)).rejects.toThrow('nextcloud down')
      h.listFails = false
      h.ledgerFails = true
      await expect(listUnitFolders(h.units)).rejects.toThrow('database down')
    })
  })

  describe('resolveUrlPath: the address of a unit folder becomes the path on Nextcloud', () => {
    it('a unit id as first segment is the unit\'s CURRENT mount point; the rest of the path is kept', async () => {
      const mount = unitMountPoint(KEY, 'Vorstand', U1)
      setup([[U1, 'Präsidium']], [[12, mount, U1]]) // renamed: the folder still carries the old name for now
      expect(await resolveUrlPath(`${U1}/Protokolle/a.pdf`)).toEqual({
        path: `${mount}/Protokolle/a.pdf`,
        unit: { unitId: U1, name: 'Präsidium', mountPoint: mount },
      })
      expect((await resolveUrlPath(U1)).path).toBe(mount)
    })

    it('the address survives the rename: the same id leads to the renamed mount point afterwards', async () => {
      setup([[U1, 'Präsidium']], [[12, unitMountPoint(KEY, 'Präsidium', U1), U1]])
      expect((await resolveUrlPath(`${U1}/x`)).path).toBe(`${unitMountPoint(KEY, 'Präsidium', U1)}/x`)
    })

    it("leaves the member's own folders and every other first segment alone", async () => {
      setup([[U1, 'Vorstand']], [[12, unitMountPoint(KEY, 'Vorstand', U1), U1]])
      expect(await resolveUrlPath('Persönlich/a.txt')).toEqual({ path: 'Persönlich/a.txt', unit: null })
      expect(await resolveUrlPath('')).toEqual({ path: '', unit: null })
    })

    it("leaves an id that is not this customer's unit (or has no folder) unchanged, so Nextcloud answers not found", async () => {
      setup([[U1, 'Vorstand']], [])
      expect((await resolveUrlPath(`${U2}/x`)).unit).toBeNull()
      expect((await resolveUrlPath(`${U1}/x`)).unit).toBeNull() // a unit without a folder
    })

    it('is case-insensitive about the id', async () => {
      const mount = unitMountPoint(KEY, 'Vorstand', U1)
      setup([[U1, 'Vorstand']], [[12, mount, U1]])
      expect((await resolveUrlPath(`${U1.toUpperCase()}/x`)).path).toBe(`${mount}/x`)
    })
  })

  describe('toAddressEntry: a listing shows addresses and unit names, never the mount point', () => {
    const mount = unitMountPoint(KEY, 'Vorstand', U1)
    const folders = byMountPoint([{ unitId: U1, name: 'Präsidium', mountPoint: mount }])
    const dir = (path: string, name: string, is_dir = true) => ({ path, name, is_dir })

    it('a top-level folder that is a unit folder is the unit id, named by the unit', () => {
      const encoded = encodeURIComponent(mount) // as Nextcloud reports the href
      expect(toAddressEntry(dir(encoded, mount), folders)).toEqual(dir(U1, 'Präsidium'))
    })

    it('an entry below a unit folder keeps its own name and gets the unit id as first segment', () => {
      expect(toAddressEntry(dir(`${encodeURIComponent(mount)}/Protokolle`, 'Protokolle'), folders)).toEqual(dir(`${U1}/Protokolle`, 'Protokolle'))
      expect(toAddressEntry(dir(`${encodeURIComponent(mount)}/a.pdf`, 'a.pdf', false), folders).path).toBe(`${U1}/a.pdf`)
    })

    it('leaves other entries as they are', () => {
      expect(toAddressEntry(dir('Persönlich', 'Persönlich'), folders)).toEqual(dir('Persönlich', 'Persönlich'))
      expect(toAddressEntry(dir('Persönlich/x', 'x'), folders)).toEqual(dir('Persönlich/x', 'x'))
    })
  })

  describe('plainTopLevelNames: the fallback when the folders could not be looked up', () => {
    it("takes this customer's key off the top-level names and leaves everything else", () => {
      const mount = unitMountPoint(KEY, 'Vorstand', U1)
      const rows = [
        { path: encodeURIComponent(mount), name: mount, is_dir: true },
        { path: 'Vorstand (f6ddcbee9b-0a1b2c3d)', name: 'Vorstand (f6ddcbee9b-0a1b2c3d)', is_dir: true },
        { path: 'x/y', name: 'y', is_dir: true },
      ]
      expect(inTenant(() => plainTopLevelNames(rows)).map((r) => r.name)).toEqual(['Vorstand', 'Vorstand (f6ddcbee9b-0a1b2c3d)', 'y'])
    })
  })

  describe('currentAddress: an old address leads to the current one', () => {
    it('the namespaced mount point of an earlier release, and today\'s, lead to the unit id', async () => {
      setup([[U1, 'Vorstand']], [[12, 'Vorstand (' + KEY + ')', U1]])
      expect(await inTenant(() => currentAddress(`Vorstand%20(${KEY})/Protokolle`.replace('%20', ' ')))).toBe(`${U1}/Protokolle`)
    })

    it('a name from before a rename still finds its unit, by the fragment of the mount point', async () => {
      setup([[U1, 'Präsidium']], [[12, unitMountPoint(KEY, 'Präsidium', U1), U1]])
      const old = `Vorstand (${KEY}-${unitFragment(U1)})`
      expect(await inTenant(() => currentAddress(`${old}/x`))).toBe(`${U1}/x`)
    })

    it('a plain name from before the namespace is not redirected: it opens as it is, with no lookup', async () => {
      setup([[U1, 'Vorstand']], [[12, 'Vorstand', U1]])
      h.listFails = true // a lookup would fail the call
      expect(await inTenant(() => currentAddress('Vorstand'))).toBeNull()
    })

    it('the plain name of the unit leads to it when exactly one unit has that name, and nowhere when two have', async () => {
      setup([[U1, 'Vorstand'], [U2, 'Vorstand']], [[12, unitMountPoint(KEY, 'Vorstand', U1), U1], [13, unitMountPoint(KEY, 'Vorstand', U2), U2]])
      expect(await inTenant(() => currentAddress(`Vorstand (${KEY})/x`))).toBeNull()
      setup([[U1, 'Vorstand']], [[12, unitMountPoint(KEY, 'Vorstand', U1), U1]])
      expect(await inTenant(() => currentAddress(`Vorstand (${KEY})/x`))).toBe(`${U1}/x`)
    })

    it("knows nothing of the member's own folders, another customer's key or an address that already is one", async () => {
      setup([[U1, 'Vorstand']], [[12, unitMountPoint(KEY, 'Vorstand', U1), U1]])
      expect(await inTenant(() => currentAddress('Persönlich/x'))).toBeNull()
      expect(await inTenant(() => currentAddress('Vorstand (f6ddcbee9b-0a1b2c3d)'))).toBeNull()
      expect(await inTenant(() => currentAddress(`${U1}/x`))).toBeNull()
      expect(await inTenant(() => currentAddress(''))).toBeNull()
    })
  })

  describe('isUnitFolderRoot', () => {
    it('is true for the top level of a unit folder by id or by its mount point, false below it and for other folders', async () => {
      const mount = unitMountPoint(KEY, 'Vorstand', U1)
      setup([[U1, 'Vorstand']], [[12, mount, U1]])
      expect(await isUnitFolderRoot(U1)).toBe(true)
      expect(await isUnitFolderRoot(mount)).toBe(true)
      // the route hands the path over decoded: an encoded spelling is another name, and Nextcloud is asked for it as such
      expect(await isUnitFolderRoot(encodeURIComponent(mount))).toBe(false)
      expect(await isUnitFolderRoot(encodeURIComponent(encodeURIComponent(mount)))).toBe(false)
      expect(await isUnitFolderRoot(`${U1}/Protokolle`)).toBe(false)
      expect(await isUnitFolderRoot('Persönlich')).toBe(false)
      expect(await isUnitFolderRoot('')).toBe(false)
    })

    it('reads a decomposed spelling of the mount point as the folder it names: Nextcloud normalizes paths', async () => {
      const mount = unitMountPoint(KEY, 'Präsidium', U1)
      setup([[U1, 'Präsidium']], [[12, mount, U1]])
      expect(mount.normalize('NFD')).not.toBe(mount.normalize('NFC'))
      expect(await isUnitFolderRoot(mount.normalize('NFD'))).toBe(true)
      expect(await isUnitFolderRoot(encodeURIComponent(mount.normalize('NFD')))).toBe(false)
      expect(await isUnitFolderRoot(`${mount.normalize('NFD')}/x`)).toBe(false)
    })
  })

  describe('a ledger row that names a folder of another customer', () => {
    const foreign = 'Vorstand (f6ddcbee9b-0a1b2c3d)'

    it('is no folder of the unit: it is left out of the list, so no address resolves to it', async () => {
      setup([[U1, 'Vorstand']], [[12, foreign, U1]])
      expect(await inTenant(() => listUnitFolders(h.units))).toEqual([])
      expect(await inTenant(() => findUnitFolder(U1))).toBeNull()
      expect(await inTenant(() => resolveUrlPath(`${U1}/x`))).toEqual({ path: `${U1}/x`, unit: null })
    })

    it('does not hide a folder without a key (from before the namespace) or one with the key of this customer', async () => {
      setup([[U1, 'Vorstand'], [U2, 'Finanzen']], [[12, 'Vorstand', U1], [13, unitMountPoint(KEY, 'Finanzen', U2), U2]])
      expect((await inTenant(() => listUnitFolders(h.units))).map((f) => f.unitId)).toEqual([U1, U2])
    })
  })

  it('isUnitSegment accepts a uuid and nothing else', () => {
    expect(isUnitSegment(U1)).toBe(true)
    expect(isUnitSegment('Vorstand')).toBe(false)
    expect(isUnitSegment(`${U1}x`)).toBe(false)
  })

  it('findUnitFolder answers null for an unknown unit', async () => {
    setup([], [])
    expect(await findUnitFolder(U1)).toBeNull()
  })

  describe('the first load after a rename, before the provisioning pass renamed the mount point (a pin)', () => {
    it('lists the folder under the unit\'s NEW name at its address, and finds it below at the OLD mount point', async () => {
      // the unit row says "Präsidium" at once (the rename commits name and mark together); Nextcloud still calls the folder "Vorstand (...)"
      setup([[U1, 'Präsidium']], [[12, unitMountPoint(KEY, 'Vorstand', U1), U1]])
      const folders = await inTenant(() => listUnitFolders(h.units))
      const old = unitMountPoint(KEY, 'Vorstand', U1)
      const row = toAddressEntry({ path: encodeURIComponent(old), name: old, is_dir: true }, byMountPoint(folders))
      expect(row).toMatchObject({ path: U1, name: 'Präsidium' })
      expect((await inTenant(() => resolveUrlPath(`${U1}/Protokolle`))).path).toBe(`${old}/Protokolle`)
      expect(JSON.stringify(row)).not.toContain('Vorstand')
    })
  })

  describe('one look-up per request', () => {
    beforeEach(() => {
      h.listCalls = 0
    })

    it('a rename (its source, the question whether that is a unit top level, its destination) reads the folder list once', async () => {
      setup([[U1, 'Vorstand']], [[12, unitMountPoint(KEY, 'Vorstand', U1), U1]])
      const lookup = createFolderLookup()
      await resolveAddress(`${U1}/a.txt`, '[t]', {}, lookup)
      await isUnitFolderRoot(`${U1}/a.txt`, lookup)
      await isUnitFolderRoot(U1, lookup)
      const dest = await resolveAddress(`${U1}/b.txt`, '[t]', {}, lookup)
      expect(dest.path).toBe(`${unitMountPoint(KEY, 'Vorstand', U1)}/b.txt`)
      expect(h.listCalls).toBe(1)
    })

    it('a listing of the top level reads the folder list once, however many entries it shows', async () => {
      setup([[U1, 'Vorstand'], [U2, 'Finanzen']], [[12, unitMountPoint(KEY, 'Vorstand', U1), U1], [13, unitMountPoint(KEY, 'Finanzen', U2), U2]])
      const lookup = createFolderLookup()
      await Promise.all([lookup.all(), lookup.all(), lookup.all()])
      expect(h.listCalls).toBe(1)
    })

    it('a lookup is not shared between requests: a rename shows at the next one', async () => {
      setup([[U1, 'Vorstand']], [[12, unitMountPoint(KEY, 'Vorstand', U1), U1]])
      expect((await resolveAddress(`${U1}/x`, '[t]', {}, createFolderLookup())).path).toBe(`${unitMountPoint(KEY, 'Vorstand', U1)}/x`)
      h.folders = [{ id: 12, mountPoint: unitMountPoint(KEY, 'Neu', U1) }]
      expect((await resolveAddress(`${U1}/x`, '[t]', {}, createFolderLookup())).path).toBe(`${unitMountPoint(KEY, 'Neu', U1)}/x`)
    })

    it('a failed look-up is answered the same way for the rest of the request, not asked again', async () => {
      setup([[U1, 'Vorstand']], [[12, unitMountPoint(KEY, 'Vorstand', U1), U1]])
      h.listFails = true
      const lookup = createFolderLookup()
      await expect(lookup.unit(U1)).rejects.toThrow('nextcloud down')
      await expect(lookup.unit(U1)).rejects.toThrow('nextcloud down')
      expect(h.listCalls).toBe(1)
    })
  })
})
