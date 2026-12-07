// @vitest-environment node
// 'files:handover-section': the address of each unit's folder, nothing of its content. The folder is found the
// way the files module finds it (unit-folders.ts: by the ledger's folder id), so a name can never lead to
// another customer's folder.
import { describe, expect, it, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({ getOrgUnit: vi.fn(), listUnitFolders: vi.fn() }))
vi.mock('$lib/server/governance/org-units-db', () => ({ getOrgUnit: h.getOrgUnit }))
vi.mock('./unit-folders', () => ({ listUnitFolders: h.listUnitFolders }))

import { filesHandoverSection } from './handover-section'

const UNIT_A = '0192f0c4-1111-7000-8000-00000000000a'
const UNIT_B = '0192f0c4-1111-7000-8000-00000000000b'
const REQ = { orgUnitIds: [UNIT_A], at: '2026-12-06', actorUserId: 'user-alice' }

const unit = (id: string, name: string, wants = true) => ({ id, name, wants_nextcloud_folder: wants })

describe('filesHandoverSection', () => {
  beforeEach(() => {
    h.getOrgUnit.mockReset()
    h.listUnitFolders.mockReset()
  })

  it('gives one item, the unit folder address, and sets the link', async () => {
    h.getOrgUnit.mockResolvedValue(unit(UNIT_A, 'Fachschaftsrat'))
    h.listUnitFolders.mockImplementation(async (units: { id: string; name: string }[]) =>
      units.map((u) => ({ unitId: u.id, name: u.name, mountPoint: 'Fachschaftsrat (k3y-0192f0c4aa)' })))
    const result = await filesHandoverSection(REQ)
    expect(result).toEqual([{
      moduleId: 'files',
      sectionType: 'unit_folder',
      items: [{ id: UNIT_A, title: 'Fachschaftsrat', detail: `/files/${UNIT_A}`, dueDate: null, assignee: null }],
      totalCount: 1,
      truncated: false,
      link: `/files/${UNIT_A}`,
    }])
  })

  it('never puts the mount point (it carries the customer key) into any field', async () => {
    h.getOrgUnit.mockResolvedValue(unit(UNIT_A, 'Fachschaftsrat'))
    h.listUnitFolders.mockResolvedValue([{ unitId: UNIT_A, name: 'Fachschaftsrat', mountPoint: 'Fachschaftsrat (k3y-0192f0c4aa)' }])
    expect(JSON.stringify(await filesHandoverSection(REQ))).not.toContain('k3y')
  })

  it('looks the folders of all units up in one call and sets no single link for several folders', async () => {
    h.getOrgUnit.mockImplementation(async (id: string) => unit(id, id === UNIT_A ? 'Alpha' : 'Beta'))
    h.listUnitFolders.mockImplementation(async (units: { id: string; name: string }[]) =>
      units.map((u) => ({ unitId: u.id, name: u.name, mountPoint: `m-${u.name}` })))
    const [section] = await filesHandoverSection({ ...REQ, orgUnitIds: [UNIT_A, UNIT_B, UNIT_A] })
    expect(h.listUnitFolders).toHaveBeenCalledTimes(1)
    expect(section!.items.map((i) => i.id)).toEqual([UNIT_A, UNIT_B])
    expect(section!.items.map((i) => i.detail)).toEqual([`/files/${UNIT_A}`, `/files/${UNIT_B}`])
    expect(section!.totalCount).toBe(2)
    expect(section!.link).toBeNull()
  })

  it('leaves out a unit that is gone, one that keeps no folder, and one whose folder is not there', async () => {
    h.getOrgUnit.mockImplementation(async (id: string) => (id === 'gone' ? null : id === 'nofolder' ? unit(id, 'Ohne', false) : unit(id, 'Mit')))
    h.listUnitFolders.mockResolvedValue([])
    const [section] = await filesHandoverSection({ ...REQ, orgUnitIds: ['gone', 'nofolder', UNIT_A] })
    expect(h.listUnitFolders).toHaveBeenCalledWith([{ id: UNIT_A, name: 'Mit', wants_nextcloud_folder: true }])
    expect(section).toMatchObject({ items: [], totalCount: 0, truncated: false, link: null })
  })

  it('does not return a folder for a unit that was not asked for, even if the folder lookup hands one over', async () => {
    h.getOrgUnit.mockResolvedValue(unit(UNIT_A, 'Alpha'))
    h.listUnitFolders.mockResolvedValue([{ unitId: UNIT_B, name: 'Beta', mountPoint: 'm' }])
    const [section] = await filesHandoverSection(REQ)
    expect(section!.items).toEqual([])
  })

  it('answers with no items and does not touch the backends for no units', async () => {
    const result = await filesHandoverSection({ ...REQ, orgUnitIds: [] })
    expect(result).toEqual([{ moduleId: 'files', sectionType: 'unit_folder', items: [], totalCount: 0, truncated: false, link: null }])
    expect(h.getOrgUnit).not.toHaveBeenCalled()
    expect(h.listUnitFolders).not.toHaveBeenCalled()
  })

  it('rejects when the ledger or Nextcloud cannot answer: never read as no folder', async () => {
    h.getOrgUnit.mockResolvedValue(unit(UNIT_A, 'Alpha'))
    h.listUnitFolders.mockRejectedValue(new Error('nextcloud down'))
    await expect(filesHandoverSection(REQ)).rejects.toHaveProperty('message', 'nextcloud down')
  })
})
