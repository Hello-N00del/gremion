// updateOrgUnit as the pure writer of the anchor row (user management, U11): the optional parent, the cycle guard and
// the freeze fence. The function never calls the kernel; in kernel mode the mirror columns (name, parent_id) pass the
// freeze only under the `structure` writer, which updateOrgUnitProvisioned sets (its own test).
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { getDb } from '../db'
import { isRosterFrozenError, setRosterWriter } from '../roster/cutover-lock'
import { setRosterMode } from './testing/kernel-mode'
import { OrgUnitCycleError, createOrgUnit, getOrgUnit, updateOrgUnit, type OrgUnit } from './org-units-db'

async function unit(name: string, parentId: string | null = null): Promise<OrgUnit> {
  return createOrgUnit({ name, description: null, parentId, kind: 'committee', visibility: 'all_members', wantsMatrixRoom: false, wantsNextcloudFolder: false })
}

beforeAll(async () => { await setRosterMode('app') })
beforeEach(async () => {
  await setRosterMode('app')
  await getDb()`TRUNCATE org_units RESTART IDENTITY CASCADE`
})
afterEach(async () => { await setRosterMode('app') })
afterAll(async () => {
  await setRosterMode('app')
  await getDb()`TRUNCATE org_units RESTART IDENTITY CASCADE`
})

describe('updateOrgUnit: the parent', () => {
  it('writes parent_id only when it is given: undefined leaves it, a uuid moves the unit, null makes it a root', async () => {
    const a = await unit('A')
    const c = await unit('C')
    const b = await unit('B', a.id)
    expect((await updateOrgUnit(b.id, { description: 'x' }))?.parent_id).toBe(a.id)
    expect((await updateOrgUnit(b.id, { parentId: c.id }))?.parent_id).toBe(c.id)
    expect((await updateOrgUnit(b.id, { name: 'B2' }))?.parent_id).toBe(c.id)
    expect((await updateOrgUnit(b.id, { parentId: null }))?.parent_id).toBeNull()
  })

  it('refuses a cycle: a unit under itself, or under one of its own descendants; nothing is written', async () => {
    const a = await unit('A')
    const b = await unit('B', a.id)
    const c = await unit('C', b.id)
    await expect(updateOrgUnit(a.id, { parentId: a.id })).rejects.toBeInstanceOf(OrgUnitCycleError)
    await expect(updateOrgUnit(a.id, { parentId: c.id })).rejects.toBeInstanceOf(OrgUnitCycleError)
    await expect(updateOrgUnit(b.id, { parentId: c.id, name: 'renamed' })).rejects.toBeInstanceOf(OrgUnitCycleError)
    expect((await getOrgUnit(a.id))?.parent_id).toBeNull()
    expect((await getOrgUnit(b.id))?.parent_id).toBe(a.id)
    expect((await getOrgUnit(b.id))?.name).toBe('B') // the refused patch wrote none of its columns
  })

  it('two moves that are each fine alone but together close a cycle: the second one waits for the first and is refused', async () => {
    const a = await unit('A')
    const b = await unit('B')
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    let firstWritten!: () => void
    const written = new Promise<void>((r) => { firstWritten = r })
    // the first move has written but not committed when the second one starts
    const first = getDb().begin(async (tx) => {
      await updateOrgUnit(tx, a.id, { parentId: b.id })
      firstWritten()
      await gate
    })
    await written
    const second = getDb().begin((tx) => updateOrgUnit(tx, b.id, { parentId: a.id })).then(() => 'moved', (e) => e)
    await new Promise((r) => setTimeout(r, 250)) // without the tree lock the second move would be through by now
    release()
    await first
    expect(await second).toBeInstanceOf(OrgUnitCycleError)
    expect((await getOrgUnit(a.id))?.parent_id).toBe(b.id)
    expect((await getOrgUnit(b.id))?.parent_id).toBeNull()
  })

  it('an unknown parent is refused by the foreign key, not written', async () => {
    const a = await unit('A')
    await expect(updateOrgUnit(a.id, { parentId: '00000000-0000-4000-8000-000000000000' })).rejects.toMatchObject({ code: '23503' })
  })
})

describe('updateOrgUnit in kernel mode (the freeze fence)', () => {
  it('a patch without name and parentId (description, visibility, child term) works without any writer setting', async () => {
    const a = await unit('A')
    await setRosterMode('kernel')
    const out = await updateOrgUnit(a.id, { description: 'neu', visibility: 'committee_only', childTerm: 'Referate' })
    expect(out).toMatchObject({ description: 'neu', visibility: 'committee_only', child_term: 'Referate', name: 'A' })
  })

  it('a rename or a move is refused by the freeze unless the transaction is the structure writer; the function itself never sets it', async () => {
    const a = await unit('A')
    const b = await unit('B')
    await setRosterMode('kernel')
    await expect(updateOrgUnit(a.id, { name: 'A2' })).rejects.toSatisfy(isRosterFrozenError)
    await expect(updateOrgUnit(a.id, { parentId: b.id })).rejects.toSatisfy(isRosterFrozenError)
    expect((await getOrgUnit(a.id))?.name).toBe('A')
    const moved = await getDb().begin(async (tx) => {
      await setRosterWriter(tx, 'structure')
      return updateOrgUnit(tx, a.id, { name: 'A2', parentId: b.id })
    })
    expect(moved).toMatchObject({ name: 'A2', parent_id: b.id })
  })
})
