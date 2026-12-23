// The bulk reads of the roster port (user management, U10a, from the wave 3 reviews): members and offices of many units in one read, the same rows
// as the reads per unit in both modes; an erased current holder reads as held, not as vacant.
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getDb } from '../db'
import { getActiveAssignment, listRoles, listRolesWithHoldersForUnits } from '../governance/governance-db'
import { listOrgUnitMembers, listOrgUnitMembersForUnits } from '../governance/org-units-db'
import { kernelWrite, systemWriter } from './system-writer'
import { legacy } from './testing/backfill-world'
import { startPortWorld, type PortWorld } from './testing/port-world'

let w: PortWorld
afterEach(async () => {
  await w.close()
  await getDb()`DELETE FROM rollout_flag`
})

describe('kernel mode', () => {
  beforeEach(async () => {
    w = await startPortWorld()
  }, 120_000)

  it('members and offices of three units (one empty, one with an erased holder) equal the reads per unit', async () => {
    const a = await w.unit()
    const b = await w.unit()
    const empty = await w.unit()
    const p1 = await w.person()
    const p2 = await w.person()
    const p3 = await w.person()
    const holder = { a: p1, b: p2 }
    const seats = await kernelWrite(async (tx) => {
      const sw = systemWriter(tx)
      await sw.startMembership({ bodyId: a.bodyId, unitId: a.unitId, personId: p1.personId, kind: 'elected_member', voting: true, validFrom: '2026-01-01' })
      await sw.startMembership({ bodyId: a.bodyId, unitId: a.unitId, personId: p2.personId, kind: 'non_voting_helper', voting: false, validFrom: '2026-01-01' })
      await sw.startMembership({ bodyId: b.bodyId, unitId: b.unitId, personId: p3.personId, kind: 'employee', voting: true, validFrom: '2026-01-01' })
      const sa = await sw.upsertSeat({ appSeatId: randomUUID(), bodyId: a.bodyId, unitId: a.unitId, title: 'Vorsitz', fillMode: 'direct_election', graceDays: 14, roleKey: null })
      const sa2 = await sw.upsertSeat({ appSeatId: randomUUID(), bodyId: a.bodyId, unitId: a.unitId, title: 'Kasse', fillMode: 'appointment', graceDays: 7, roleKey: null })
      const sb = await sw.upsertSeat({ appSeatId: randomUUID(), bodyId: b.bodyId, unitId: b.unitId, title: 'Schrift', fillMode: 'appointment', graceDays: 14, roleKey: null })
      await sw.startTenure({ bodyId: a.bodyId, seatId: sa.seatId, personId: holder.a.personId, startsOn: '2026-01-01', plannedEndOn: '2999-01-01' })
      const erased = await sw.ensureErasedPlaceholder()
      await sw.startTenure({ bodyId: b.bodyId, seatId: sb.seatId, personId: erased, startsOn: '2026-01-01', plannedEndOn: '2999-01-01' })
      return { sa, sa2, sb }
    })
    void seats
    const ids = [a.appUnitId, b.appUnitId, empty.appUnitId]
    const members = await listOrgUnitMembersForUnits(ids)
    for (const id of ids) expect(members.get(id), id).toEqual(await listOrgUnitMembers(id))
    expect(members.get(empty.appUnitId)).toEqual([])
    expect(members.get(a.appUnitId)).toHaveLength(2)

    const roles = await listRolesWithHoldersForUnits(ids)
    for (const id of ids) {
      const single = await listRoles(id)
      const bulk = roles.get(id)!
      expect(bulk.map(({ currentAssignment: _c, ...r }) => r), id).toEqual(single.map((r) => ({ ...r })))
      for (const r of bulk) {
        const held = await getActiveAssignment(r.id)
        expect(r.currentAssignment === null ? null : { ...r.currentAssignment, created_at: undefined }, `${id} ${r.name}`).toEqual(held === null ? null : { ...held, created_at: undefined })
      }
    }
    expect(roles.get(empty.appUnitId)).toEqual([])
    // the vacant office is vacant, the erased holder still HOLDS the office
    expect(roles.get(a.appUnitId)!.find((r) => r.name === 'Kasse')!.currentAssignment).toBeNull()
    expect(roles.get(b.appUnitId)![0]!.currentAssignment).toMatchObject({ user_keycloak_id: 'erased' })
    expect(roles.get(a.appUnitId)!.find((r) => r.name === 'Vorsitz')!.currentAssignment).toMatchObject({ user_keycloak_id: p1.sub })
  })

  it('asking for nothing asks nothing', async () => {
    expect((await listOrgUnitMembersForUnits([])).size).toBe(0)
    expect((await listRolesWithHoldersForUnits([])).size).toBe(0)
  })
})

describe('app mode', () => {
  beforeEach(async () => {
    w = await startPortWorld({ flag: 'app' })
  }, 120_000)

  it('the legacy tables answer the same shape: every unit has an entry, the holder is the live assignment', async () => {
    const a = await legacy.unit({ name: 'A' })
    const b = await legacy.unit({ name: 'B' })
    const empty = await legacy.unit({ name: 'Leer' })
    const s1 = randomUUID()
    const s2 = randomUUID()
    await legacy.member({ unit: a, sub: s1 })
    await legacy.member({ unit: a, sub: s2, type: 'unelected', voting: false })
    await legacy.member({ unit: b, sub: s1 })
    const seatA = await legacy.seat({ unit: a, name: 'Vorsitz' })
    await legacy.seat({ unit: a, name: 'Kasse' })
    await legacy.assignment({ seat: seatA, sub: s1 })
    const ids = [a, b, empty]
    const members = await listOrgUnitMembersForUnits(ids)
    for (const id of ids) expect((members.get(id) ?? []).map((m) => m.id).sort(), id).toEqual((await listOrgUnitMembers(id)).map((m) => m.id).sort())
    const roles = await listRolesWithHoldersForUnits(ids)
    expect([...roles.keys()].sort()).toEqual([...ids].sort())
    expect(roles.get(a)!.map((r) => r.name)).toEqual(['Kasse', 'Vorsitz'])
    expect(roles.get(a)!.find((r) => r.name === 'Vorsitz')!.currentAssignment).toMatchObject({ user_keycloak_id: s1 })
    expect(roles.get(a)!.find((r) => r.name === 'Kasse')!.currentAssignment).toBeNull()
    expect(roles.get(empty)).toEqual([])
  })
})
