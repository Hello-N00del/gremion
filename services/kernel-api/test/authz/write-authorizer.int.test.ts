// TASK-081 G3: the PDP bound to the identity domain service's WriteAuthorizer seam,
// over a real PG18 kernel database made by the shipped chain (core, bodies, authz).
// A granted body_admin can create an org unit in ITS body; every other person-token
// write is refused (default deny holds wherever decide() says no) and a refusal
// writes nothing: no row, no outbox event.
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../../src/app/build.ts'
import { pdpWriteAuthorizer } from '../../src/authz/write-authorizer.ts'
import { GrantError } from '../../src/authz/errors.ts'
import { BodiesError } from '../../src/bodies/errors.ts'
import { createBodiesService } from '../../src/bodies/service.ts'
import { APEX, edge, fakeDeps, tenantRow, world } from '../harness/fakes.ts'
import { buildWorld, insertOrgUnit, makeRegistry, seedGrant, type World } from './world.ts'
import { uuidv7 } from './db.ts'

let w: World
const reg = makeRegistry(['publishing', 'votes', 'board', 'calendar', 'finance'])
const svc = () => createBodiesService({ authorizer: pdpWriteAuthorizer(reg.read) })
const ctxOf = (person: string) => ({ sql: w.db.app, customerId: w.db.customerId, actor: { kind: 'person' as const, id: w.persons[person]! } })
const counts = async () => {
  const [r] = await w.db.admin<{ units: number; bodies: number; persons: number; outbox: number }[]>`
    SELECT (SELECT count(*)::int FROM idt.org_unit) AS units, (SELECT count(*)::int FROM idt.body) AS bodies,
           (SELECT count(*)::int FROM idt.person) AS persons, (SELECT count(*)::int FROM idt.outbox) AS outbox`
  return r!
}
const refused = async (p: Promise<unknown>) => {
  const err = await p.then(() => null, (e: unknown) => e)
  expect(err).toBeInstanceOf(BodiesError)
  expect((err as BodiesError).code).toBe('FORBIDDEN')
}
/** A refusal that names the reason of the reach: the actor holds the right elsewhere, not here. */
const outOfReach = async (p: Promise<unknown>) => {
  const err = await p.then(() => null, (e: unknown) => e)
  expect(err).toBeInstanceOf(GrantError)
  expect((err as GrantError).code).toBe('unit_scope')
}

beforeAll(async () => {
  w = await buildWorld('writeauth', undefined, ['alice', 'bob', 'carol', 'dave', 'erin', 'ca', 'it', 'zed', 'cap', 'unitadm'])
  const g = (person: string, bodyId: string, key: string) => seedGrant(w.db.admin, w.db.customerId, { bodyId, personId: w.persons[person]!, key })
  await g('alice', w.bodyA, 'body_admin')
  await g('carol', w.bodyA, 'member')
  await g('ca', w.verwaltung, 'council_admin')
  await g('it', w.verwaltung, 'it_admin')
  await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyA, personId: w.persons.bob!, key: 'body_admin', validFrom: new Date(Date.now() - 7200_000).toISOString(), validUntil: new Date(Date.now() - 3600_000).toISOString() })
  await g('dave', w.bodyA, 'body_admin')
  await w.db.admin`UPDATE idt.authz_grant SET state = 'revoked', revoked_at = now(), revoke_reason = 'manual', revoked_by_kind = 'system' WHERE subject_person_id = ${w.persons.dave}::uuid`
}, 120_000)
afterAll(async () => {
  await w?.db.close()
})

describe('G3: a granted body_admin can create an org unit', () => {
  it('in the body it holds the role in: the unit exists, attributed to that person, and its event is queued', async () => {
    const before = await counts()
    const out = await svc().createOrgUnit(ctxOf('alice'), { bodyId: w.bodyA, kindKey: 'council', name: 'Rat A' })
    const [u] = await w.db.admin<{ body_id: string; created_by_kind: string; created_by: string }[]>`SELECT body_id::text, created_by_kind, created_by::text FROM idt.org_unit WHERE org_unit_id = ${out.orgUnitId}::uuid`
    expect(u).toEqual({ body_id: w.bodyA, created_by_kind: 'person', created_by: w.persons.alice })
    expect(await counts()).toEqual({ ...before, units: before.units + 1, outbox: before.outbox + 1 })
  })

  it('and only there: the same role in body A does not reach body B (TRD-429), and nothing is written', async () => {
    const before = await counts()
    await refused(svc().createOrgUnit(ctxOf('alice'), { bodyId: w.bodyB, kindKey: 'council', name: 'Rat B' }))
    expect(await counts()).toEqual(before)
  })
})

describe('the scope form: a committee question and a customer question are asked the way the app asks them', () => {
  let unitA: string
  let unitB: string
  // an office gets its own bundle through the role domain: the signed-in person's token and the module registry belong to the call
  const signedIn = (person: string) => ({ ...ctxOf(person), claims: { sub: `sub-${person}`, acr: 'loa2', auth_time: Math.floor(Date.now() / 1000) - 10 }, enabledModules: reg.read })
  const seatIn = (person: string, unit: string, body = w.bodyA) =>
    svc().createSeat(signedIn(person), { bodyId: body, orgUnitId: unit, title: 'Amt', seatKind: 'office', fillMode: 'appointment', voting: false })
  beforeAll(async () => {
    unitA = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'committee', 'Ausschuss A')
    unitB = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyB, 'committee', 'Ausschuss B')
    await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyA, personId: w.persons.unitadm!, key: 'body_admin', resource: { kind: 'org_unit', id: unitA } })
    // a bare customer-level capability held in the administration body (no role carries it)
    await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.verwaltung, personId: w.persons.cap!, kind: 'capability', key: 'idt.person.manage' })
  })
  it('a customer-wide council admin reaches an ordinary committee of any body', async () => {
    expect((await seatIn('ca', unitA)).seatId).toBeTruthy()
    expect((await seatIn('ca', unitB, w.bodyB)).seatId).toBeTruthy()
  })
  it('a committee admin reaches their own committee and, with the reach named, not the other one', async () => {
    expect((await seatIn('unitadm', unitA)).seatId).toBeTruthy()
    await outOfReach(seatIn('unitadm', unitB, w.bodyB))
    await refused(seatIn('zed', unitA))
  })
  it('a bare customer-level capability in the administration body is no customer-wide authority', async () => {
    const before = await counts()
    await refused(svc().invitePerson(ctxOf('cap'), { email: 'cap1@example.test', displayName: 'Cap One' }))
    expect(await counts()).toEqual(before)
  })
  it('a unit of another body than the one named is refused', async () => {
    const err = await svc().createSeat(signedIn('ca'), { bodyId: w.bodyA, orgUnitId: unitB, title: 'Amt', seatKind: 'office', fillMode: 'appointment', voting: false }).then(() => null, (e: unknown) => e)
    expect(err).toBeInstanceOf(BodiesError)
  })
})

describe('G3: default deny holds wherever the PDP says no, and a refusal writes nothing', () => {
  it.each([
    ['a person with no grant', 'zed'],
    ['a person holding only the member role (no structure capability)', 'carol'],
    ['a body_admin whose grant has expired', 'bob'],
    ['a body_admin whose grant was revoked', 'dave'],
  ])('%s: createOrgUnit is FORBIDDEN', async (_why, person) => {
    const before = await counts()
    await refused(svc().createOrgUnit(ctxOf(person), { bodyId: w.bodyA, kindKey: 'council', name: 'Rat X' }))
    expect(await counts()).toEqual(before)
  })

  it('a customer-level write is decided in the verwaltung: a body_admin may not invite a person, a council_admin / it_admin held there may', async () => {
    const before = await counts()
    await refused(svc().invitePerson(ctxOf('alice'), { email: 'x1@example.test', displayName: 'X One' }))
    expect(await counts()).toEqual(before)
    await svc().invitePerson(ctxOf('ca'), { email: 'x2@example.test', displayName: 'X Two' })
    await svc().invitePerson(ctxOf('it'), { email: 'x3@example.test', displayName: 'X Three' })
    expect(await counts()).toMatchObject({ persons: before.persons + 2, outbox: before.outbox + 2 })
  })

  it('a top-level body needs structure authority in the verwaltung: council_admin yes, it_admin yes (catalogue 1.2.0: it_admin carries every non-statute right, as the old it-admin ladder did), body_admin no', async () => {
    const before = await counts()
    await refused(svc().createBody(ctxOf('alice'), { kindKey: 'initiative', name: 'Initiative Alice' }))
    expect(await counts()).toEqual(before)
    await svc().createBody(ctxOf('ca'), { kindKey: 'initiative', name: 'Initiative CA' })
    await svc().createBody(ctxOf('it'), { kindKey: 'initiative', name: 'Initiative It' })
    expect(await counts()).toMatchObject({ bodies: before.bodies + 2, outbox: before.outbox + 2 })
  })

  it('a grant is read at decision time: the write that was allowed is refused once the grant is revoked', async () => {
    const grantId = await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyA, personId: w.persons.erin!, key: 'body_admin' })
    await svc().createOrgUnit(ctxOf('erin'), { bodyId: w.bodyA, kindKey: 'council', name: 'Rat Erin' })
    await w.db.admin`UPDATE idt.authz_grant SET state = 'revoked', revoked_at = now(), revoke_reason = 'manual', revoked_by_kind = 'system' WHERE grant_id = ${grantId}::uuid`
    const before = await counts()
    await refused(svc().createOrgUnit(ctxOf('erin'), { bodyId: w.bodyA, kindKey: 'council', name: 'Rat Late' }))
    expect(await counts()).toEqual(before)
  })

  it('an operator actor is not the PDP\'s to authorize (it uses operatorAuthorizer, not this one)', async () => {
    const before = await counts()
    await refused(svc().createOrgUnit({ sql: w.db.app, customerId: w.db.customerId, actor: { kind: 'operator', id: uuidv7() } }, { bodyId: w.bodyA, kindKey: 'council', name: 'Rat Op' }))
    expect(await counts()).toEqual(before)
  })
})

describe('G3: the decision runs inside the own transaction of the write (no second pooled connection)', () => {
  it('more concurrent writes than the pool has connections all settle (a second pooled connection per write would wedge the pool)', async () => {
    // an app pool of 2: every write holds one connection for its transaction, so a decision that checks out a
    // SECOND connection from the same pool leaves N > 2 writers each waiting on a connection nobody frees
    const pool = w.db.appPool(2)
    try {
      const ctx = { sql: pool, customerId: w.db.customerId, actor: { kind: 'person' as const, id: w.persons.alice! } }
      const writes = Array.from({ length: 6 }, (_, i) => svc().createOrgUnit(ctx, { bodyId: w.bodyA, kindKey: 'council', name: `Rat Conc ${i}` }))
      const settled = Promise.allSettled(writes).then((r) => r.map((x) => x.status))
      const timeout = new Promise<string>((res) => setTimeout(() => res('TIMEOUT'), 15_000))
      const out = await Promise.race([settled, timeout])
      expect(out).toEqual(Array(6).fill('fulfilled'))
    } finally {
      await pool.end({ timeout: 2 }).catch(() => {})
    }
  }, 30_000)
})

describe('G3 over HTTP: a person token writes only with a grant', () => {
  const HOST = `t.${APEX}`
  let app: FastifyInstance
  const tokens = new Map<string, Record<string, unknown>>([
    ['tok-zed', { sub: 'sub-zed' }],
    ['tok-ca', { sub: 'sub-ca' }],
  ])
  beforeAll(async () => {
    const fw = world()
    fw.tenants.set(w.db.customerId, tenantRow(w.db.customerId, 'writeauth'))
    fw.domains.set(HOST, w.db.customerId)
    const { deps } = fakeDeps(fw, {
      tokens: { verify: async (token) => tokens.get(token) ?? Promise.reject(new Error('bad token')) },
      tenantDb: { sqlFor: async () => w.db.app },
      authorizer: pdpWriteAuthorizer(reg.read),
    })
    app = buildApp({}, deps)
  })
  afterAll(async () => {
    await app?.close()
  })
  const create = (tok: string, name: string) =>
    app.inject({ method: 'POST', url: '/api/v1/bodies', headers: edge(HOST, tok, { 'content-type': 'application/json' }), payload: { kindKey: 'initiative', name } })

  it('an ungranted person-token write is 403 problem+json and writes nothing', async () => {
    const before = await counts()
    const r = await create('tok-zed', 'Initiative Zed')
    expect(r.statusCode).toBe(403)
    expect(r.headers['content-type']).toMatch(/problem\+json/)
    expect(await counts()).toEqual(before)
  })

  it('the same write by a person granted council_admin in the verwaltung is 201 and creates the body', async () => {
    const before = await counts()
    const r = await create('tok-ca', 'Initiative Http')
    expect(r.statusCode, r.body).toBe(201)
    const [b] = await w.db.admin<{ name: string; created_by: string }[]>`SELECT name, created_by::text FROM idt.body WHERE body_id = ${r.json().id}::uuid`
    expect(b).toEqual({ name: 'Initiative Http', created_by: w.persons.ca })
    expect(await counts()).toMatchObject({ bodies: before.bodies + 1 })
  })
})
