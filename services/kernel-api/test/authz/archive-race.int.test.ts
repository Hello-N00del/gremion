// A placement that runs beside the archive of its committee. Two connections on a real PG18 kernel database: one holds the archive (or the
// placement) open, the other runs the operation, which has to wait and then see the committed state. No live membership or tenure appears in
// an archived committee.
import type { Sql } from '@gremion/db'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { operatorAuthorizer } from '../../src/bodies/authz.ts'
import { createBodiesService, type OpCtx } from '../../src/bodies/service.ts'
import { buildWorld, dayOffset, insertMembership, insertOrgUnit, insertSeat, insertTenure, type World } from './world.ts'

let w: World
let pool: Sql
const svc = createBodiesService({ authorizer: operatorAuthorizer })
const ctx = (): OpCtx => ({ sql: pool, customerId: w.db.customerId, actor: { kind: 'operator', id: w.persons.op! } })

beforeAll(async () => {
  w = await buildWorld('archiverace', undefined, ['op', 'p1', 'p2'])
  pool = w.db.appPool(4)
}, 240_000)
afterAll(async () => {
  await pool?.end({ timeout: 5 })
  await w?.db.close()
})

const day = (n: number) => dayOffset(w.db.admin, n)
const newUnit = () => insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'committee', `Ausschuss ${Math.random()}`)
const newSeat = (unit: string) => insertSeat(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: unit, title: 'Amt' })
const outcome = (p: Promise<unknown>) => p.then(() => 'accepted', (e: { code?: string }) => e.code ?? 'error')
const lockWaiters = async () =>
  Number((await w.db.admin`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)[0]!.n)
/** Waits until `n` sessions wait for a lock; false when `over` says the operation finished without waiting. */
const waiting = async (n: number, over: () => boolean): Promise<boolean> => {
  for (let i = 0; i < 400; i++) {
    if (over()) return false
    if ((await lockWaiters()) >= n) return true
    await new Promise((r) => setTimeout(r, 25))
  }
  return false
}
/** What is live in a committee: memberships, tenures and active seats. */
const live = async (unit: string) =>
  (await w.db.admin`
    SELECT (SELECT count(*)::int FROM idt.membership WHERE org_unit_id = ${unit}::uuid AND idt.is_live(valid_from, valid_until, ended_at)) AS members,
           (SELECT count(*)::int FROM idt.tenure t JOIN idt.seat s ON s.seat_id = t.seat_id WHERE s.org_unit_id = ${unit}::uuid AND idt.is_live(t.starts_on, t.ended_on, t.ended_at)) AS holders,
           (SELECT count(*)::int FROM idt.seat WHERE org_unit_id = ${unit}::uuid AND state = 'active') AS seats`)[0]

/** Holds the committee as an archive that has not committed, runs `act` beside it, commits. Answers [did it wait, how it ended]. */
const duringArchive = async (unit: string, act: () => Promise<unknown>): Promise<[boolean, string]> => {
  const held = await w.db.admin.reserve()
  try {
    await held`BEGIN`
    await held`UPDATE idt.org_unit SET state = 'archived', archived_at = now() WHERE org_unit_id = ${unit}::uuid`
    let over = false
    const running = outcome(act()).finally(() => (over = true))
    const waited = await waiting(1, () => over)
    await held`COMMIT`
    return [waited, await running]
  } finally {
    held.release()
  }
}

describe('beside an archive that commits first', () => {
  it('a membership is not started', async () => {
    const unit = await newUnit()
    const from = await day(-1)
    expect(await duringArchive(unit, () => svc.startMembership(ctx(), { personId: w.persons.p1!, bodyId: w.bodyA, orgUnitId: unit, participationKind: 'elected_member', voting: true, validFrom: from, source: 'admin' }))).toEqual([true, 'INVALID'])
    expect(await live(unit)).toMatchObject({ members: 0 })
  })
  it('a tenure is not started', async () => {
    const unit = await newUnit()
    const seat = await newSeat(unit)
    const from = await day(-1)
    expect(await duringArchive(unit, () => svc.startTenure(ctx(), { seatId: seat, personId: w.persons.p1!, startsOn: from, source: 'appointment' }))).toEqual([true, 'INVALID'])
    expect(await live(unit)).toMatchObject({ holders: 0 })
  })
  it('a lapsed membership is not corrected back to life; a correction that leaves it lapsed is taken', async () => {
    const unit = await newUnit()
    const m = await insertMembership(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: unit, personId: w.persons.p1!, validFrom: await day(-30), validUntil: await day(-10) })
    expect(await duringArchive(unit, () => svc.correctMembership(ctx(), m, { validUntil: null }))).toEqual([true, 'INVALID'])
    expect(await live(unit)).toMatchObject({ members: 0 })
    expect(await outcome(svc.correctMembership(ctx(), m, { validUntil: await day(-5) }))).toBe('accepted')
  })
  it('a lapsed tenure is not corrected back to life; a correction that leaves it lapsed is taken', async () => {
    const unit = await newUnit()
    const t = await insertTenure(w.db.admin, w.db.customerId, { bodyId: w.bodyA, seatId: await newSeat(unit), personId: w.persons.p1!, startsOn: await day(-30), endedOn: await day(-10) })
    const later = await day(10)
    expect(await duringArchive(unit, () => svc.correctTenure(ctx(), t, { endedOn: later }))).toEqual([true, 'INVALID'])
    expect(await live(unit)).toMatchObject({ holders: 0 })
    expect(await outcome(svc.correctTenure(ctx(), t, { endedOn: await day(-5) }))).toBe('accepted')
  })
  it('a seat is neither created in the committee nor moved into it', async () => {
    const unit = await newUnit()
    expect(await duringArchive(unit, () => svc.createSeat(ctx(), { bodyId: w.bodyA, orgUnitId: unit, title: 'Neu', seatKind: 'office', fillMode: 'appointment', voting: false }))).toEqual([true, 'INVALID'])
    const other = await newUnit()
    const seat = await newSeat(other)
    await insertTenure(w.db.admin, w.db.customerId, { bodyId: w.bodyA, seatId: seat, personId: w.persons.p2!, startsOn: await day(-3) })
    const target = await newUnit()
    expect(await duringArchive(target, () => svc.updateSeat(ctx(), seat, { orgUnitId: target }))).toEqual([true, 'INVALID'])
    expect(await live(unit)).toMatchObject({ seats: 0 })
    expect(await live(target)).toMatchObject({ seats: 0, holders: 0 })
  })
})

describe('an archive beside a placement that was first', () => {
  /** Holds the event table, so that the placement stops after its rows are written and before it commits, then runs the archive beside it. */
  const archiveBehind = async (unit: string, place: () => Promise<unknown>): Promise<[string, string]> => {
    const held = await w.db.admin.reserve()
    try {
      await held`BEGIN`
      await held`LOCK TABLE idt.outbox IN EXCLUSIVE MODE`
      let placed = false
      const placing = outcome(place()).finally(() => (placed = true))
      expect(await waiting(1, () => placed)).toBe(true)
      let archived = false
      const archiving = outcome(svc.updateOrgUnit(ctx(), unit, { state: 'archived' })).finally(() => (archived = true))
      expect(await waiting(2, () => archived)).toBe(true)
      await held`COMMIT`
      return [await placing, await archiving]
    } finally {
      held.release()
    }
  }
  it('the archive waits and ends the membership that was being started', async () => {
    const unit = await newUnit()
    const from = await day(-1)
    expect(await archiveBehind(unit, () => svc.startMembership(ctx(), { personId: w.persons.p2!, bodyId: w.bodyA, orgUnitId: unit, participationKind: 'elected_member', voting: true, validFrom: from, source: 'admin' }))).toEqual(['accepted', 'accepted'])
    expect(await live(unit)).toMatchObject({ members: 0 })
  })
  it('the archive waits and ends the tenure that was being started', async () => {
    const unit = await newUnit()
    const seat = await newSeat(unit)
    const from = await day(-1)
    expect(await archiveBehind(unit, () => svc.startTenure(ctx(), { seatId: seat, personId: w.persons.p2!, startsOn: from, source: 'appointment' }))).toEqual(['accepted', 'accepted'])
    expect(await live(unit)).toMatchObject({ holders: 0, seats: 0 })
  })
})
