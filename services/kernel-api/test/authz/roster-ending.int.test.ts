// Ending rows of the roster: what archiving a committee does with rows that have not started (withdrawn, parked, held on no day) and with the
// end reason a row already carries. Driven over HTTP on a real PG18 kernel database; the rows, the ledger and the outbox are read from the
// database, not from the answer.
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../../src/app/build.ts'
import { pdpWriteAuthorizer } from '../../src/authz/write-authorizer.ts'
import { operatorAuthorizer } from '../../src/bodies/authz.ts'
import { createBodiesService, type OpCtx } from '../../src/bodies/service.ts'
import { APEX, edge, fakeDeps, tenantRow, world } from '../harness/fakes.ts'
import { ALL_MODULES, buildWorld, dayOffset, insertOrgUnit, insertSeat, insertTenure, makeRegistry, seedGrant, type World } from './world.ts'

const HOST = `t.${APEX}`
const NOW = () => Math.floor(Date.now() / 1000)
const PEOPLE = ['ca', 'p1', 'p2', 'p3', 'p4', 'p5']

let w: World
let app: FastifyInstance
const reg = makeRegistry(ALL_MODULES)
const claims = new Map<string, Record<string, unknown>>()
const person = (name: string) => w.persons[name]!
const tok = (name: string) => `tok-${name}`
const fresh = (name: string) => ({ sub: `sub-${name}`, acr: 'loa2', auth_time: NOW() - 20 })

const call = (method: 'GET' | 'POST' | 'PATCH', url: string, who: string, payload?: unknown) =>
  app.inject({ method, url, headers: edge(HOST, tok(who), payload === undefined ? {} : { 'content-type': 'application/json' }), ...(payload === undefined ? {} : { payload: payload as never }) })
const post = (url: string, payload: unknown, who = 'ca') => call('POST', url, who, payload)
const patch = (url: string, payload: unknown, who = 'ca') => call('PATCH', url, who, payload)
const day = (n: number) => dayOffset(w.db.admin, n)
const newUnit = (name: string) => insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'committee', name)
const newSeat = (unit: string, title: string) => insertSeat(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: unit, title })
const archive = async (unit: string) => {
  const r = await patch(`/api/v1/org-units/${unit}`, { state: 'archived' })
  expect(r.statusCode, r.body).toBe(200)
}
const place = async (unit: string, who: string, o: Record<string, unknown>): Promise<string> => {
  const r = await post(`/api/v1/bodies/${w.bodyA}/memberships`, { personId: person(who), orgUnitId: unit, participationKind: 'elected_member', voting: true, ...o })
  expect(r.statusCode, r.body).toBe(201)
  return r.json().id as string
}
const membershipRow = async (id: string) =>
  (await w.db.admin`SELECT valid_from::text AS s, valid_until::text AS e, end_reason AS reason, ended_at IS NOT NULL AS stamped FROM idt.membership WHERE membership_id = ${id}::uuid`)[0]! as unknown as { s: string; e: string | null; reason: string | null; stamped: boolean }
const tenureRow = async (id: string) =>
  (await w.db.admin`SELECT starts_on::text AS s, ended_on::text AS e, end_reason AS reason, ended_at IS NOT NULL AS stamped FROM idt.tenure WHERE tenure_id = ${id}::uuid`)[0]! as unknown as { s: string; e: string | null; reason: string | null; stamped: boolean }
const endedEvent = async (id: string) =>
  (await w.db.admin<{ data: Record<string, unknown> }[]>`SELECT data FROM idt.outbox WHERE aggregate_id = ${id}::uuid AND event_type LIKE '%.ended.v1' ORDER BY aggregate_version DESC LIMIT 1`)[0]!.data
type Ledger = { before: Record<string, unknown> | null; after: Record<string, unknown> }
const ledger = async (column: 'membership_id' | 'tenure_id', id: string): Promise<Ledger> =>
  (await w.db.admin.unsafe(`SELECT before, after FROM idt.roster_change WHERE ${column} = '${id}'::uuid ORDER BY at DESC, change_id DESC LIMIT 1`))[0] as unknown as Ledger

beforeAll(async () => {
  w = await buildWorld('rosterending', undefined, PEOPLE)
  await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.verwaltung, personId: person('ca'), key: 'council_admin' })
  const fw = world()
  fw.tenants.set(w.db.customerId, tenantRow(w.db.customerId, 'rosterending'))
  fw.domains.set(HOST, w.db.customerId)
  fw.enabled.set(w.db.customerId, ALL_MODULES.map((moduleKey) => ({ moduleKey, semver: '1.0.0' })))
  for (const p of PEOPLE) claims.set(tok(p), fresh(p))
  const { deps } = fakeDeps(fw, {
    tokens: { verify: async (token) => claims.get(token) ?? Promise.reject(new Error('bad token')) },
    tenantDb: { sqlFor: async () => w.db.app },
    kernelDb: async () => w.db.app,
    authorizer: pdpWriteAuthorizer(reg.read),
  })
  app = buildApp({}, deps)
}, 240_000)
afterAll(async () => {
  await app?.close()
  await w?.db.close()
})

describe('archiving a committee', () => {
  it('withdraws a membership and a tenure that have not started: parked, held on no day, the ledger keeps the planned start', async () => {
    const unit = await newUnit('Noch nicht begonnen')
    const seat = await newSeat(unit, 'Vorsitz')
    const ahead = await day(12)
    const m = await place(unit, 'p1', { validFrom: ahead })
    const t = (await post(`/api/v1/seats/${seat}/tenures`, { personId: person('p2'), startsOn: ahead, source: 'election' })).json().id as string
    await archive(unit)

    const mr = await membershipRow(m)
    const tr = await tenureRow(t)
    expect([mr.s < '1911-01-01', mr.e === mr.s, mr.stamped, mr.reason]).toEqual([true, true, true, 'removed'])
    expect([tr.s < '1911-01-01', tr.e === tr.s, tr.stamped, tr.reason]).toEqual([true, true, true, 'removed'])

    for (const d of [await day(0), ahead, await day(40)]) {
      const listed = (await call('GET', `/api/v1/bodies/${w.bodyA}/memberships?asOf=${d}`, 'ca')).json().memberships.map((x: { membershipId: string }) => x.membershipId)
      expect([d, listed.includes(m)]).toEqual([d, false])
    }
    expect((await call('GET', `/api/v1/seats/${seat}/tenures`, 'ca')).json().tenures.map((x: { tenureId: string }) => x.tenureId)).not.toContain(t)

    expect(await ledger('membership_id', m)).toEqual({
      before: { voting: true, valid_from: ahead },
      after: { voting: false, ended_on: mr.e, now: true, end_reason: 'removed', withdrawn_before_start: true },
    })
    expect(await ledger('tenure_id', t)).toEqual({
      before: { seat_id: seat, starts_on: ahead },
      after: { ended_on: tr.e, end_reason: 'removed', now: true, withdrawn_before_start: true },
    })
    expect(await endedEvent(m)).toMatchObject({ valid_until: mr.e, end_reason: 'removed' })
    expect(await endedEvent(t)).toMatchObject({ ended_on: tr.e, end_reason: 'removed' })
  })

  it('gives several rows that have not started a parked day each', async () => {
    const unit = await newUnit('Zwei Planungen')
    const seat = await newSeat(unit, 'Kasse')
    const m1 = await place(unit, 'p3', { validFrom: await day(10), validUntil: await day(12) })
    const m2 = await place(unit, 'p3', { validFrom: await day(20) })
    const t1 = await insertTenure(w.db.admin, w.db.customerId, { bodyId: w.bodyA, seatId: seat, personId: person('p4'), startsOn: await day(10), endedOn: await day(12) })
    const t2 = await insertTenure(w.db.admin, w.db.customerId, { bodyId: w.bodyA, seatId: seat, personId: person('p4'), startsOn: await day(20) })
    await archive(unit)
    const members = [await membershipRow(m1), await membershipRow(m2)]
    const holders = [await tenureRow(t1), await tenureRow(t2)]
    expect([...members, ...holders].every((r) => r.s < '1911-01-01' && r.e === r.s && r.stamped)).toBe(true)
    expect(new Set(members.map((r) => r.s)).size).toBe(2)
    expect(new Set(holders.map((r) => r.s)).size).toBe(2)
    // the one that already carried a reason keeps it
    expect(holders.map((r) => r.reason)).toEqual(['term_end', 'removed'])
    expect(await endedEvent(t1)).toMatchObject({ end_reason: 'term_end' })
    expect((await ledger('tenure_id', t1)).after).toMatchObject({ end_reason: 'term_end', withdrawn_before_start: true })
  })

  it('ends started rows today and carries each row\'s own end reason into the events and the ledger', async () => {
    const unit = await newUnit('Laufend')
    const seatOwn = await newSeat(unit, 'Mit Grund')
    const seatOpen = await newSeat(unit, 'Ohne Grund')
    const since = await day(-20)
    const planned = await day(8)
    const m = await place(unit, 'p1', { validFrom: since })
    const open = await place(unit, 'p2', { validFrom: since })
    expect((await post(`/api/v1/memberships/${m}/end`, { endedOn: planned, endReason: 'resigned' })).statusCode).toBe(200)
    const t = (await post(`/api/v1/seats/${seatOwn}/tenures`, { personId: person('p3'), startsOn: since, source: 'election' })).json().id as string
    const tOpen = (await post(`/api/v1/seats/${seatOpen}/tenures`, { personId: person('p4'), startsOn: since, source: 'election' })).json().id as string
    expect((await post(`/api/v1/tenures/${t}/end`, { endedOn: planned, endReason: 'resigned' })).statusCode).toBe(200)
    await archive(unit)
    const today = await day(0)
    for (const [id, reason] of [[m, 'resigned'], [open, 'removed']] as const) {
      expect(await membershipRow(id)).toEqual({ s: since, e: today, reason, stamped: true })
      expect(await endedEvent(id)).toMatchObject({ valid_until: today, end_reason: reason })
      expect((await ledger('membership_id', id)).after).toEqual({ voting: false, ended_on: today, now: true, end_reason: reason })
    }
    for (const [id, reason] of [[t, 'resigned'], [tOpen, 'removed']] as const) {
      expect(await tenureRow(id)).toEqual({ s: since, e: today, reason, stamped: true })
      expect(await endedEvent(id)).toMatchObject({ ended_on: today, end_reason: reason })
      expect((await ledger('tenure_id', id)).after).toEqual({ ended_on: today, end_reason: reason, now: true })
    }
  })
})

describe('the end of a term is never later than the holder\'s effective end (planned end plus grace)', () => {
  const type = (res: { json(): { type?: string } }) => res.json().type?.replace('urn:gremion:problem:', '')
  /** A committee of its own with one office (grace 14 days) held by `who` since 60 days, planned to end `planned` days from today. */
  const held = async (who: string, planned: number | null, label: string) => {
    const unit = await newUnit(`Frist ${label}`)
    const seat = await newSeat(unit, `Amt ${label}`)
    const r = await post(`/api/v1/seats/${seat}/tenures`, { personId: person(who), startsOn: await day(-60), source: 'election', ...(planned === null ? {} : { plannedEndOn: await day(planned) }) })
    expect(r.statusCode, r.body).toBe(201)
    return { unit, seat, id: r.json().id as string }
  }
  const end = (id: string, payload: Record<string, unknown>, who = 'ca') => post(`/api/v1/tenures/${id}/end`, payload, who)
  const changes = async () => Number((await w.db.admin`SELECT count(*)::int AS n FROM idt.roster_change`)[0]!.n)

  it('refuses a later date (400) and writes nothing; the last day of the grace period and an earlier day are accepted', async () => {
    const a = await held('p1', 10, 'A')
    const before = await changes()
    const late = await end(a.id, { endedOn: await day(25) })
    expect([late.statusCode, type(late)]).toEqual([400, 'validation-failed'])
    expect(await tenureRow(a.id)).toMatchObject({ e: null, reason: null })
    expect(await changes()).toBe(before)
    expect((await end(a.id, { endedOn: await day(24) })).statusCode).toBe(200)
    const b = await held('p1', 10, 'B')
    expect((await end(b.id, { endedOn: await day(3) })).statusCode).toBe(200)
  })

  it('holds for the holder ending their own office, whatever right they have over the committee', async () => {
    const own = await held('p5', 10, 'Eigen')
    await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyA, personId: person('p5'), key: 'body_admin', resource: { kind: 'org_unit', id: own.unit } })
    const late = await end(own.id, { endedOn: await day(400) }, 'p5')
    expect([late.statusCode, type(late)]).toEqual([400, 'validation-failed'])
    expect(await tenureRow(own.id)).toMatchObject({ e: null })
    expect((await end(own.id, { endedOn: await day(2) }, 'p5')).statusCode).toBe(200)
  })

  it('an office with no planned end has no such limit', async () => {
    const open = await held('p2', null, 'Offen')
    expect((await end(open.id, { endedOn: await day(400) })).statusCode).toBe(200)
  })

  it('ending a lapsed term now keeps its last day; ending a running one now is today', async () => {
    const lapsed = await held('p2', -30, 'Abgelaufen')
    expect((await end(lapsed.id, { now: true })).statusCode).toBe(200)
    expect(await tenureRow(lapsed.id)).toMatchObject({ e: await day(-16), stamped: true })
    expect(await endedEvent(lapsed.id)).toMatchObject({ ended_on: await day(-16) })
    const running = await held('p2', 30, 'Laufend')
    expect((await end(running.id, { now: true })).statusCode).toBe(200)
    expect(await tenureRow(running.id)).toMatchObject({ e: await day(0), stamped: true })
  })

  it('holds for ending several at once: one later date ends none; now keeps each lapsed last day', async () => {
    const short = await held('p3', 0, 'Kurz')
    const long = await held('p3', 100, 'Lang')
    const late = await post('/api/v1/tenures/end-bulk', { tenureIds: [long.id, short.id], endedOn: await day(20) })
    expect([late.statusCode, type(late)]).toEqual([400, 'validation-failed'])
    expect([(await tenureRow(long.id)).e, (await tenureRow(short.id)).e]).toEqual([null, null])
    const lapsed = await held('p3', -30, 'Alt')
    expect((await post('/api/v1/tenures/end-bulk', { tenureIds: [lapsed.id, short.id], now: true })).statusCode).toBe(200)
    expect([(await tenureRow(lapsed.id)).e, (await tenureRow(short.id)).e]).toEqual([await day(-16), await day(0)])
  })

  it('a hand-over leaves a predecessor whose own end is earlier on that day, as a term end; otherwise the day before the new start', async () => {
    const takeOver = async (seat: string, startsOn: string) => {
      const r = await post(`/api/v1/seats/${seat}/tenures`, { personId: person('p4'), startsOn, source: 'appointment', succession: true })
      expect(r.statusCode, r.body).toBe(201)
      return r.json().id as string
    }
    const lapsed = await held('p1', -30, 'Nachfolge A')
    const next = await takeOver(lapsed.seat, await day(0))
    expect(await tenureRow(lapsed.id)).toMatchObject({ e: await day(-16), reason: 'term_end' })
    expect(await endedEvent(lapsed.id)).toMatchObject({ ended_on: await day(-16), end_reason: 'term_end' })
    expect((await w.db.admin`SELECT source FROM idt.tenure WHERE tenure_id = ${next}::uuid`)[0]!.source).toBe('succession')

    const later = await held('p1', 5, 'Nachfolge B')
    await takeOver(later.seat, await day(40))
    expect(await tenureRow(later.id)).toMatchObject({ e: await day(19), reason: 'term_end' })

    const running = await held('p1', 30, 'Nachfolge C')
    await takeOver(running.seat, await day(0))
    expect(await tenureRow(running.id)).toMatchObject({ e: await day(-1), reason: 'succeeded' })

    const open = await held('p1', null, 'Nachfolge D')
    await takeOver(open.seat, await day(0))
    expect(await tenureRow(open.id)).toMatchObject({ e: await day(-1), reason: 'succeeded' })
  })

  it('the archive of a committee keeps the last day of a lapsed term', async () => {
    const lapsed = await held('p2', -30, 'Archiv')
    await archive(lapsed.unit)
    expect(await tenureRow(lapsed.id)).toEqual({ s: await day(-60), e: await day(-16), reason: 'removed', stamped: true })
  })
})

describe('correctTenure (the service; no route carries it)', () => {
  const svc = createBodiesService({ authorizer: pdpWriteAuthorizer(reg.read) })
  const as = (who: string): OpCtx => ({ sql: w.db.app, customerId: w.db.customerId, actor: { kind: 'person', id: person(who) }, claims: fresh(who), enabledModules: reg.read })
  const code = async (p: Promise<unknown>) => (await p.then(() => 'accepted', (e: { code?: string }) => e.code ?? 'error'))
  /** An office of its own held by `who`, seeded as the owner: started 10 days ago, planned to end in 10 days. */
  const term = async (who: string, endedOn?: string) => {
    const unit = await newUnit(`Korrektur ${Math.random()}`)
    const seat = await newSeat(unit, 'Amt')
    const id = await insertTenure(w.db.admin, w.db.customerId, { bodyId: w.bodyA, seatId: seat, personId: person(who), startsOn: await day(-10), plannedEndOn: await day(10), ...(endedOn ? { endedOn } : {}) })
    return { unit, id }
  }
  const dates = async (id: string) => (await w.db.admin`SELECT starts_on::text AS s, planned_end_on::text AS p, ended_on::text AS e, row_version::int AS v FROM idt.tenure WHERE tenure_id = ${id}::uuid`)[0]

  it('takes calendar days written as YYYY-MM-DD only, and writes nothing for anything else', async () => {
    const t = await term('p1', await day(5))
    const before = await dates(t.id)
    const odd = ['12/31/2030', ' 2031-01-01', '2031-1-5', '20310105', '2031-02-30', '2031-13-01', '0000-01-01', '2031-01-01T00:00:00Z', 'infinity', 'tomorrow', '']
    for (const value of odd) {
      for (const field of ['startsOn', 'plannedEndOn', 'endedOn'] as const) {
        expect([field, value, await code(svc.correctTenure(as('ca'), t.id, { [field]: value }))]).toEqual([field, value, 'INVALID'])
      }
    }
    expect(await dates(t.id)).toEqual(before)
    expect(await code(svc.correctTenure(as('ca'), t.id, { plannedEndOn: '2028-02-29' }))).toBe('accepted')
  })

  it('a planned end through endTenure takes the same spelling', async () => {
    const t = await term('p1')
    const before = await dates(t.id)
    for (const endedOn of ['12/31/2030', ' 2031-01-01', '2031-02-30']) {
      expect([endedOn, await code(svc.endTenure(as('ca'), t.id, { endedOn, endReason: 'resigned' }))]).toEqual([endedOn, 'INVALID'])
    }
    expect(await dates(t.id)).toEqual(before)
  })

  it('never lengthens the own office: the holder shortens it, another administrator or the system lengthens it', async () => {
    const own = await term('ca')
    const ended = await term('ca', await day(5))
    const before = [await dates(own.id), await dates(ended.id)]
    for (const [id, i] of [
      [own.id, { startsOn: await day(-20) }],
      [own.id, { plannedEndOn: await day(30) }],
      [own.id, { plannedEndOn: null }],
      [ended.id, { endedOn: await day(8) }],
    ] as const) {
      expect([i, await code(svc.correctTenure(as('ca'), id, i))]).toEqual([i, 'self_grant'])
    }
    expect([await dates(own.id), await dates(ended.id)]).toEqual(before)
    expect(await code(svc.correctTenure(as('ca'), own.id, { plannedEndOn: await day(8) }))).toBe('accepted')
    const other = await term('p2')
    expect(await code(svc.correctTenure(as('ca'), other.id, { plannedEndOn: await day(30) }))).toBe('accepted')
    const system = createBodiesService({ authorizer: operatorAuthorizer })
    expect(await code(system.correctTenure({ sql: w.db.app, customerId: w.db.customerId, actor: { kind: 'system', id: null } }, own.id, { plannedEndOn: await day(40) }))).toBe('accepted')
  })
})
