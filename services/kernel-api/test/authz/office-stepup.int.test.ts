// usermgmt A15: an office whose bundle holds a privileged right is handled like issuing or revoking the same role directly: a signed-in
// person without a fresh second factor gets 401 insufficient_user_authentication and NOTHING is written (no tenure, no change of a
// predecessor, no derived grant, no ledger row, no outbox event). An office with no privileged right, or with no bundle, asks for nothing.
// Covers startTenure (succession included), endTenure, endTenuresBulk, updateSeat raising the grace period of an occupied seat and
// correctTenure lengthening a term. Every refusal sits beside the neighbouring case that must succeed. The rows are counted on the
// database, not read from the answer.
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../../src/app/build.ts'
import { pdpWriteAuthorizer } from '../../src/authz/write-authorizer.ts'
import { operatorAuthorizer } from '../../src/bodies/authz.ts'
import { BodiesError } from '../../src/bodies/errors.ts'
import { GrantError } from '../../src/authz/errors.ts'
import { createBodiesService, type OpCtx } from '../../src/bodies/service.ts'
import { APEX, edge, fakeDeps, tenantRow, world } from '../harness/fakes.ts'
import { buildWorld, dayOffset, insertCustomRole, insertOrgUnit, insertSeat, makeRegistry, seedGrant, ALL_MODULES, type World } from './world.ts'

const HOST = `t.${APEX}`
const NOW = () => Math.floor(Date.now() / 1000)
const HOLDERS = Array.from({ length: 24 }, (_, i) => `h${i + 1}`)
const PEOPLE = ['ca', 'ca2', 'plain', 'adm2', ...HOLDERS]
const PRIV = ['idt.membership.manage']
const ORDINARY = ['gov.meeting.chair']

let w: World
let app: FastifyInstance
let unitA: string
let unitB: string
const reg = makeRegistry(ALL_MODULES)
const claims = new Map<string, Record<string, unknown>>()
const person = (name: string) => w.persons[name]!
const tok = (name: string) => `tok-${name}`
const fresh = (name: string) => ({ sub: `sub-${name}`, acr: 'loa2', auth_time: NOW() - 20 })
const staleClaims = (name: string) => ({ sub: `sub-${name}`, acr: 'loa2', auth_time: NOW() - 4000 })

const call = (method: 'POST' | 'PATCH', url: string, who: string, payload: unknown) =>
  app.inject({ method, url, headers: edge(HOST, tok(who), { 'content-type': 'application/json' }), payload: payload as never })
const post = (url: string, who: string, payload: unknown) => call('POST', url, who, payload)
const patch = (url: string, who: string, payload: unknown) => call('PATCH', url, who, payload)
const type = (res: { json(): { type?: string } }) => res.json().type?.replace('urn:gremion:problem:', '')
/** Runs `fn` with the token of `who` made stale, whatever happens restores the fresh one. */
const stale = async <T>(who: string, fn: () => Promise<T>): Promise<T> => {
  claims.set(tok(who), staleClaims(who))
  try {
    return await fn()
  } finally {
    claims.set(tok(who), fresh(who))
  }
}
const count = async (table: string) => Number((await w.db.admin.unsafe(`SELECT count(*)::int AS n FROM ${table}`))[0]!.n)
/** What a refused write must leave untouched. */
const snap = async () => ({ tenure: await count('idt.tenure'), grant: await count('idt.authz_grant'), change: await count('idt.roster_change'), outbox: await count('idt.outbox') })
const tenureRow = async (id: string) => (await w.db.admin`SELECT starts_on::text AS s, planned_end_on::text AS p, ended_on::text AS e, end_reason, ended_at IS NOT NULL AS stamped, row_version::int AS v FROM idt.tenure WHERE tenure_id = ${id}::uuid`)[0]!
const openGrants = async (tenureId: string) => (await w.db.admin`SELECT count(*)::int AS n FROM idt.authz_grant WHERE origin_tenure_id = ${tenureId}::uuid AND state IN ('active', 'scheduled')`)[0]!.n as number
const graceOf = async (seatId: string) => (await w.db.admin`SELECT grace_days::int AS g FROM idt.seat WHERE seat_id = ${seatId}::uuid`)[0]!.g as number
const day = (n: number) => dayOffset(w.db.admin, n)

/** A seat of committee A (or the given unit) whose bundle holds `keys`, made by the customer-wide admin on a fresh login. */
const newSeat = async (title: string, keys: string[], unit = unitA, body = w.bodyA): Promise<string> => {
  const s = await post(`/api/v1/bodies/${body}/seats`, 'ca', { orgUnitId: unit, title, seatKind: 'office', fillMode: 'appointment', voting: false })
  expect(s.statusCode, s.body).toBe(201)
  const id = s.json().id as string
  if (keys.length > 0) expect((await patch(`/api/v1/seats/${id}`, 'ca', { capabilityKeys: keys })).statusCode).toBe(200)
  return id
}
/** A tenure made on a fresh login. */
const holder = async (seatId: string, who: string, o: Record<string, unknown> = {}): Promise<string> => {
  const t = await post(`/api/v1/seats/${seatId}/tenures`, 'ca', { personId: person(who), startsOn: await day(-10), source: 'appointment', ...o })
  expect(t.statusCode, t.body).toBe(201)
  return t.json().id as string
}

beforeAll(async () => {
  w = await buildWorld('officestepup', undefined, PEOPLE)
  unitA = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'committee', 'Haushalt')
  unitB = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyB, 'committee', 'Technik')
  const g = (bodyId: string, who: string, key: string, resource?: { kind: string; id: string }) =>
    seedGrant(w.db.admin, w.db.customerId, { bodyId, personId: person(who), key, ...(resource ? { resource } : {}) })
  await g(w.verwaltung, 'ca', 'council_admin')
  await g(w.verwaltung, 'ca2', 'council_admin')
  await g(w.bodyB, 'adm2', 'body_admin', { kind: 'org_unit', id: unitB })
  const fw = world()
  fw.tenants.set(w.db.customerId, tenantRow(w.db.customerId, 'officestepup'))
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

describe('startTenure', () => {
  it('a stale login on an office with a privileged right is refused with 401 and the step-up challenge, and nothing is written', async () => {
    const seat = await newSeat('Kasse A', PRIV)
    const before = await snap()
    const r = await stale('ca', () => post(`/api/v1/seats/${seat}/tenures`, 'ca', { personId: person('h1'), startsOn: '2026-01-05', source: 'appointment' }))
    expect([r.statusCode, type(r)]).toEqual([401, 'insufficient-user-authentication'])
    expect(r.headers['www-authenticate']).toContain('insufficient_user_authentication')
    expect(await snap()).toEqual(before)
  })
  it('the same request on a fresh login is accepted', async () => {
    const seat = await newSeat('Kasse B', PRIV)
    const r = await post(`/api/v1/seats/${seat}/tenures`, 'ca', { personId: person('h1'), startsOn: await day(-1), source: 'appointment' })
    expect(r.statusCode, r.body).toBe(201)
    expect(await openGrants(r.json().id)).toBe(1)
  })
  it('an ordinary office needs no fresh login, nor does an office with no bundle at all', async () => {
    const ordinary = await newSeat('Beisitz A', ORDINARY)
    const o = await stale('ca', () => post(`/api/v1/seats/${ordinary}/tenures`, 'ca', { personId: person('h2'), startsOn: '2026-01-05', source: 'appointment' }))
    expect(o.statusCode, o.body).toBe(201)
    const empty = await newSeat('Beisitz B', [])
    const e = await stale('ca', () => post(`/api/v1/seats/${empty}/tenures`, 'ca', { personId: person('h2'), startsOn: '2026-01-05', source: 'appointment' }))
    expect(e.statusCode, e.body).toBe(201)
    const none = await newSeat('Beisitz C', [])
    await w.db.admin`UPDATE idt.seat SET conferred_role_key = NULL WHERE seat_id = ${none}::uuid`
    const n = await stale('ca', () => post(`/api/v1/seats/${none}/tenures`, 'ca', { personId: person('h2'), startsOn: '2026-01-05', source: 'appointment' }))
    expect(n.statusCode, n.body).toBe(201)
  })
  it('privileged means the role row: its flag, or a privileged right among its keys, each on its own', async () => {
    const flagged = await insertSeat(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: unitA, title: 'Markiert' })
    await insertCustomRole(w.db.admin, w.db.customerId, 'ofc_aaaaaaaaaaa1', { owner: unitA, capabilityKeys: ORDINARY, privileged: true })
    await w.db.admin`UPDATE idt.seat SET conferred_role_key = 'ofc_aaaaaaaaaaa1' WHERE seat_id = ${flagged}::uuid`
    const keyed = await insertSeat(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: unitA, title: 'Schluessel' })
    await insertCustomRole(w.db.admin, w.db.customerId, 'ofc_aaaaaaaaaaa2', { owner: unitA, capabilityKeys: PRIV, privileged: false })
    await w.db.admin`UPDATE idt.seat SET conferred_role_key = 'ofc_aaaaaaaaaaa2' WHERE seat_id = ${keyed}::uuid`
    for (const seat of [flagged, keyed]) {
      const before = await snap()
      const r = await stale('ca', () => post(`/api/v1/seats/${seat}/tenures`, 'ca', { personId: person('h3'), startsOn: '2026-01-05', source: 'appointment' }))
      expect([r.statusCode, type(r)]).toEqual([401, 'insufficient-user-authentication'])
      expect(await snap()).toEqual(before)
      expect((await post(`/api/v1/seats/${seat}/tenures`, 'ca', { personId: person('h3'), startsOn: await day(-1), source: 'appointment' })).statusCode).toBe(201)
    }
  })
  it('a succession on a stale login leaves the predecessor in office, with the grant, and writes nothing; on a fresh login it hands over', async () => {
    const seat = await newSeat('Kasse C', PRIV)
    const prev = await holder(seat, 'h4')
    const before = await snap()
    const prevBefore = await tenureRow(prev)
    const today = await day(0)
    const r = await stale('ca', () => post(`/api/v1/seats/${seat}/tenures`, 'ca', { personId: person('h5'), startsOn: today, source: 'appointment', succession: true }))
    expect([r.statusCode, type(r)]).toEqual([401, 'insufficient-user-authentication'])
    expect(await snap()).toEqual(before)
    expect(await tenureRow(prev)).toEqual(prevBefore)
    expect(prevBefore).toMatchObject({ e: null, end_reason: null })
    expect(await openGrants(prev)).toBe(1)
    const ok = await post(`/api/v1/seats/${seat}/tenures`, 'ca', { personId: person('h5'), startsOn: today, source: 'appointment', succession: true })
    expect(ok.statusCode, ok.body).toBe(201)
    expect(await tenureRow(prev)).toMatchObject({ end_reason: 'succeeded' })
  })
  it('a person without the right is told 403, never asked for a login; the self-grant fence keeps its place and code', async () => {
    const seat = await newSeat('Kasse D', PRIV)
    const before = await snap()
    for (const login of [true, false]) {
      const go = () => post(`/api/v1/seats/${seat}/tenures`, 'plain', { personId: person('h6'), startsOn: '2026-01-05', source: 'appointment' })
      const r = login ? await go() : await stale('plain', go)
      expect([login, r.statusCode, type(r)]).toEqual([login, 403, 'forbidden'])
    }
    const self = await stale('ca', () => post(`/api/v1/seats/${seat}/tenures`, 'ca', { personId: person('ca'), startsOn: '2026-01-05', source: 'appointment' }))
    expect([self.statusCode, type(self)]).toEqual([403, 'self-grant'])
    expect(await snap()).toEqual(before)
  })
})

describe('endTenure', () => {
  it('a stale login ending the holder of a privileged office is refused with 401 and nothing is written; a fresh login ends it', async () => {
    const seat = await newSeat('Ende A', PRIV)
    const t = await holder(seat, 'h7')
    const before = await snap()
    const tBefore = await tenureRow(t)
    for (const body of [{ endReason: 'removed', now: true }, { endReason: 'term_end', endedOn: await day(5) }]) {
      const r = await stale('ca', () => post(`/api/v1/tenures/${t}/end`, 'ca', body))
      expect([r.statusCode, type(r)]).toEqual([401, 'insufficient-user-authentication'])
      expect(r.headers['www-authenticate']).toContain('insufficient_user_authentication')
    }
    expect(await snap()).toEqual(before)
    expect(await tenureRow(t)).toEqual(tBefore)
    expect(await openGrants(t)).toBe(1)
    const ok = await post(`/api/v1/tenures/${t}/end`, 'ca', { endReason: 'removed', now: true })
    expect(ok.statusCode, ok.body).toBe(200)
    expect(await openGrants(t)).toBe(0)
  })
  it('an ordinary office ends on a stale login; so does one with no bundle', async () => {
    const seat = await newSeat('Ende B', ORDINARY)
    const t = await holder(seat, 'h8')
    expect((await stale('ca', () => post(`/api/v1/tenures/${t}/end`, 'ca', { endReason: 'removed', now: true }))).statusCode).toBe(200)
    const bare = await newSeat('Ende C', [])
    await w.db.admin`UPDATE idt.seat SET conferred_role_key = NULL WHERE seat_id = ${bare}::uuid`
    const t2 = await holder(bare, 'h8')
    expect((await stale('ca', () => post(`/api/v1/tenures/${t2}/end`, 'ca', { endReason: 'removed', now: true }))).statusCode).toBe(200)
  })
  it('the state check keeps its place: an office that is already over is 400 on a stale login, not a login prompt; no right is 403', async () => {
    const seat = await newSeat('Ende D', PRIV)
    const t = await holder(seat, 'h9')
    expect((await post(`/api/v1/tenures/${t}/end`, 'ca', { endReason: 'term_end', endedOn: await day(-2) })).statusCode).toBe(200)
    const yesterday = await day(-1)
    const over = await stale('ca', () => post(`/api/v1/tenures/${t}/end`, 'ca', { endReason: 'term_end', endedOn: yesterday }))
    expect(over.statusCode, over.body).toBe(400)
    const live = await holder(seat, 'h10', { startsOn: await day(-1) })
    const noRight = await stale('plain', () => post(`/api/v1/tenures/${live}/end`, 'plain', { endReason: 'removed', now: true }))
    expect([noRight.statusCode, type(noRight)]).toEqual([403, 'forbidden'])
  })
})

describe('endTenuresBulk', () => {
  it('one privileged office among ordinary ones refuses the whole call on a stale login: not even the ordinary ones are ended', async () => {
    const ord = await newSeat('Sammel O', ORDINARY)
    const priv = await newSeat('Sammel P', PRIV)
    const a = await holder(ord, 'h11')
    const b = await holder(priv, 'h12')
    const c = await holder(await newSeat('Sammel O2', ORDINARY), 'h13')
    const before = await snap()
    const snapshots = await Promise.all([a, b, c].map(tenureRow))
    const r = await stale('ca', () => post('/api/v1/tenures/end-bulk', 'ca', { tenureIds: [a, b, c], now: true, endReason: 'removed' }))
    expect([r.statusCode, type(r)]).toEqual([401, 'insufficient-user-authentication'])
    expect(await snap()).toEqual(before)
    expect(await Promise.all([a, b, c].map(tenureRow))).toEqual(snapshots)
    const ok = await post('/api/v1/tenures/end-bulk', 'ca', { tenureIds: [a, b, c], now: true, endReason: 'removed' })
    expect(ok.statusCode, ok.body).toBe(200)
    expect(ok.json().tenures).toHaveLength(3)
  })
  it('a list of ordinary offices ends on a stale login', async () => {
    const ids = [await holder(await newSeat('Sammel O3', ORDINARY), 'h14'), await holder(await newSeat('Sammel O4', []), 'h15')]
    const r = await stale('ca', () => post('/api/v1/tenures/end-bulk', 'ca', { tenureIds: ids, now: true, endReason: 'removed' }))
    expect(r.statusCode, r.body).toBe(200)
  })
  it('authority is judged for every row before any login is asked: a row outside the caller\'s reach is 403 even when a privileged row of theirs comes first', async () => {
    const mine = await newSeat('Sammel B', PRIV, unitB, w.bodyB)
    const far = await newSeat('Sammel A', ORDINARY)
    const t1 = await holder(mine, 'h16')
    const t2 = await holder(far, 'h17')
    const before = await snap()
    const r = await stale('adm2', () => post('/api/v1/tenures/end-bulk', 'adm2', { tenureIds: [t1, t2], now: true, endReason: 'removed' }))
    expect([r.statusCode, type(r)]).toEqual([403, 'unit-scope'])
    expect(await snap()).toEqual(before)
    // the neighbouring case: the privileged row of their own committee alone asks for the login
    const alone = await stale('adm2', () => post('/api/v1/tenures/end-bulk', 'adm2', { tenureIds: [t1], now: true, endReason: 'removed' }))
    expect([alone.statusCode, type(alone)]).toEqual([401, 'insufficient-user-authentication'])
    expect((await post('/api/v1/tenures/end-bulk', 'adm2', { tenureIds: [t1], now: true, endReason: 'removed' })).statusCode).toBe(200)
  })
})

describe('updateSeat raising the grace period', () => {
  it('on an occupied seat with a privileged bundle a stale login is refused with 401 and nothing changes; a fresh login raises it', async () => {
    const seat = await newSeat('Gnade A', PRIV)
    const t = await holder(seat, 'h18', { plannedEndOn: await day(-5) })
    const before = await snap()
    const grace = await graceOf(seat)
    const r = await stale('ca', () => patch(`/api/v1/seats/${seat}`, 'ca', { graceDays: grace + 30 }))
    expect([r.statusCode, type(r)]).toEqual([401, 'insufficient-user-authentication'])
    expect(r.headers['www-authenticate']).toContain('insufficient_user_authentication')
    expect(await graceOf(seat)).toBe(grace)
    expect(await snap()).toEqual(before)
    const ok = await patch(`/api/v1/seats/${seat}`, 'ca', { graceDays: grace + 30 })
    expect(ok.statusCode, ok.body).toBe(200)
    expect(await graceOf(seat)).toBe(grace + 30)
    expect(await openGrants(t)).toBe(1)
  })
  it('lowering it, an empty seat, an ordinary bundle and a holder who is long gone ask for nothing new', async () => {
    const occupied = await newSeat('Gnade B', PRIV)
    await holder(occupied, 'h19', { plannedEndOn: await day(5) })
    expect((await stale('ca', () => patch(`/api/v1/seats/${occupied}`, 'ca', { graceDays: 3 }))).statusCode).toBe(200)
    const empty = await newSeat('Gnade C', PRIV)
    expect((await stale('ca', () => patch(`/api/v1/seats/${empty}`, 'ca', { graceDays: 60 }))).statusCode).toBe(200)
    const ordinary = await newSeat('Gnade D', ORDINARY)
    await holder(ordinary, 'h20')
    expect((await stale('ca', () => patch(`/api/v1/seats/${ordinary}`, 'ca', { graceDays: 60 }))).statusCode).toBe(200)
    const past = await newSeat('Gnade E', PRIV)
    const gone = await holder(past, 'h21')
    expect((await post(`/api/v1/tenures/${gone}/end`, 'ca', { endReason: 'term_end', endedOn: await day(-2) })).statusCode).toBe(200)
    expect((await stale('ca', () => patch(`/api/v1/seats/${past}`, 'ca', { graceDays: 70 }))).statusCode).toBe(200)
  })
  it('a title change on an occupied privileged seat asks for nothing; no right is 403', async () => {
    const seat = await newSeat('Gnade F', PRIV)
    await holder(seat, 'h22')
    expect((await stale('ca', () => patch(`/api/v1/seats/${seat}`, 'ca', { title: 'Gnade F2' }))).statusCode).toBe(200)
    const r = await stale('plain', () => patch(`/api/v1/seats/${seat}`, 'plain', { graceDays: 80 }))
    expect([r.statusCode, type(r)]).toEqual([403, 'forbidden'])
  })
})

describe('correctTenure (the service; no route carries it yet)', () => {
  const svc = createBodiesService({ authorizer: pdpWriteAuthorizer(reg.read) })
  const ctxOf = (who: string, c?: Record<string, unknown>): OpCtx => ({
    sql: w.db.app, customerId: w.db.customerId, actor: { kind: 'person', id: person(who) }, ...(c ? { claims: c } : {}), enabledModules: reg.read,
  })
  const refusal = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as unknown
  /** A tenure of a privileged (or ordinary) office, started 10 days ago and planned to end in 10 days. */
  const term = async (keys: string[], who: string, o: Record<string, unknown> = {}) => holder(await newSeat(`Amt ${Math.random().toString(36).slice(2, 8)}`, keys), who, { plannedEndOn: await day(10), ...o })

  it('lengthening a term of a privileged office on a stale login is refused (401) and nothing is written: an earlier start, a later or removed planned end, a later end', async () => {
    const t = await term(PRIV, 'h23')
    const ended = await term(PRIV, 'h24')
    expect((await post(`/api/v1/tenures/${ended}/end`, 'ca', { endReason: 'term_end', endedOn: await day(10) })).statusCode).toBe(200)
    const before = await snap()
    const rows = [await tenureRow(t), await tenureRow(ended)]
    const cases: [string, string, Record<string, unknown>][] = [
      ['earlier start', t, { startsOn: await day(-20) }],
      ['later planned end', t, { plannedEndOn: await day(30) }],
      ['removed planned end', t, { plannedEndOn: null }],
      ['later end', ended, { endedOn: await day(20) }],
    ]
    for (const [what, id, i] of cases) {
      const e = await refusal(svc.correctTenure(ctxOf('ca', staleClaims('ca')), id, i))
      expect([what, e instanceof GrantError && e.code], what).toEqual([what, 'insufficient_user_authentication'])
    }
    expect(await snap()).toEqual(before)
    expect([await tenureRow(t), await tenureRow(ended)]).toEqual(rows)
    // on a fresh login each one is accepted
    for (const [what, id, i] of cases) expect(await svc.correctTenure(ctxOf('ca', fresh('ca')), id, i), what).toMatchObject({ tenureId: id })
  })
  it('shortening a term asks for nothing: a later start, an earlier planned end, a first planned end, an earlier end', async () => {
    const t = await term(PRIV, 'h23', { startsOn: await day(-20) })
    const open = await holder(await newSeat('Amt offen', PRIV), 'h24')
    const ended = await term(PRIV, 'h22')
    expect((await post(`/api/v1/tenures/${ended}/end`, 'ca', { endReason: 'term_end', endedOn: await day(10) })).statusCode).toBe(200)
    const stale_ = ctxOf('ca', staleClaims('ca'))
    for (const [id, i] of [[t, { startsOn: await day(-10) }], [t, { plannedEndOn: await day(5) }], [open, { plannedEndOn: await day(5) }], [ended, { endedOn: await day(4) }]] as const) {
      expect(await svc.correctTenure(stale_, id, i)).toMatchObject({ tenureId: id })
    }
  })
  it('lengthening a term of an ordinary office asks for nothing; no right is a plain refusal, never a login prompt', async () => {
    const t = await term(ORDINARY, 'h23')
    expect(await svc.correctTenure(ctxOf('ca', staleClaims('ca')), t, { plannedEndOn: await day(30) })).toMatchObject({ tenureId: t })
    const priv = await term(PRIV, 'h24')
    const e = await refusal(svc.correctTenure(ctxOf('plain', staleClaims('plain')), priv, { plannedEndOn: await day(30) }))
    expect(e).toBeInstanceOf(BodiesError)
    expect((e as BodiesError).code).toBe('FORBIDDEN')
  })
  it('a person with no claims at all is treated as not fresh (fail closed), and a system actor, which has no login, passes', async () => {
    const t = await term(PRIV, 'h22')
    const e = await refusal(svc.correctTenure(ctxOf('ca'), t, { plannedEndOn: await day(30) }))
    expect(e instanceof GrantError && e.code).toBe('insufficient_user_authentication')
    const sys = createBodiesService({ authorizer: operatorAuthorizer })
    const ctx: OpCtx = { sql: w.db.app, customerId: w.db.customerId, actor: { kind: 'system', id: null } }
    expect(await sys.correctTenure(ctx, t, { plannedEndOn: await day(30) })).toMatchObject({ tenureId: t })
  })
})

describe('an actor that is not a person has no login', () => {
  it('the system and the operator start, end and bulk-end offices with a privileged bundle without any claims', async () => {
    const sys = createBodiesService({ authorizer: operatorAuthorizer })
    for (const actor of [{ kind: 'system', id: null }, { kind: 'operator', id: person('ca') }] as const) {
      const ctx: OpCtx = { sql: w.db.app, customerId: w.db.customerId, actor }
      const seat = await newSeat(`System ${actor.kind}`, PRIV)
      const s1 = await sys.startTenure(ctx, { seatId: seat, personId: person('h1'), startsOn: await day(-3), source: 'appointment' })
      const seat2 = await newSeat(`System2 ${actor.kind}`, PRIV)
      const s2 = await sys.startTenure(ctx, { seatId: seat2, personId: person('h2'), startsOn: await day(-3), source: 'appointment' })
      expect(await sys.endTenure(ctx, s1.tenureId, { endReason: 'removed', now: true })).toMatchObject({ tenureId: s1.tenureId })
      const bulk = await sys.endTenuresBulk(ctx, { tenureIds: [s2.tenureId], endReason: 'removed', now: true })
      expect(bulk.tenures).toHaveLength(1)
    }
  })
})
