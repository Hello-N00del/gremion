// TASK-115 (TRD-068, TRD-088): the body and unit scope library over a real PG18 kernel database made by
// the shipped chain, under the non-superuser app role (FORCE RLS binds). Every deny is paired with an
// allow in the same data.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bodiesOfPerson, orgUnitsOfPerson } from '../../../src/bodies/scope/index.ts'
import { uuidv7 } from '../../authz/db.ts'
import { buildWorld, insertPerson, seedGrant, type World } from '../../authz/world.ts'
import { insertOrgUnit } from './harness.ts'

let w: World
let w2: World
const past = (ms: number) => new Date(Date.now() - ms).toISOString()
const future = (ms: number) => new Date(Date.now() + ms).toISOString()

beforeAll(async () => {
  w = await buildWorld('bscope')
  w2 = await buildWorld('bscope2')
}, 240_000)
afterAll(async () => {
  await Promise.allSettled([w?.db.close(), w2?.db.close()])
})

const list = (who: string, world: World = w) => bodiesOfPerson(world.db.app, world.db.customerId, { personId: world.persons[who]! })
const seed = (bodyId: string, who: string, key: string, o: Record<string, unknown> = {}) => seedGrant(w.db.admin, w.db.customerId, { bodyId, personId: w.persons[who]!, key, ...o })
const person = async (sub: string) => {
  const id = uuidv7()
  await insertPerson(w.db.admin, w.db.customerId, id, sub)
  return id
}
const ids = (rows: { bodyId: string }[]) => rows.map((r) => r.bodyId)

describe('switcher list: bodiesOfPerson', () => {
  it('lists exactly the bodies the person holds a grant in, with kind and name; a person with no grant gets an empty list', async () => {
    await seed(w.bodyA, 'alice', 'member')
    await seed(w.bodyB, 'alice', 'idt.body.read', { kind: 'capability' })
    await seed(w.bodyA, 'bob', 'member')
    const alice = await list('alice')
    expect(alice.map((b) => b.bodyId).sort()).toEqual([w.bodyA, w.bodyB].sort())
    for (const b of alice) expect(b).toEqual({ bodyId: b.bodyId, kindKey: 'fachschaftsrat', name: expect.stringMatching(/^fachschaftsrat-/) })
    expect(ids(await list('bob'))).toEqual([w.bodyA])
    expect(await list('admin')).toEqual([])
  })

  it('two grants in one body list the body once', async () => {
    const p = await person('sub-twice')
    await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyA, personId: p, key: 'member' })
    await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyA, personId: p, key: 'idt.body.read', kind: 'capability' })
    expect(ids(await bodiesOfPerson(w.db.app, w.db.customerId, { personId: p }))).toEqual([w.bodyA])
  })

  it('the order is stable: by name, then by body id (archived bodies may share a name)', async () => {
    const p = await person('sub-order')
    const lo = uuidv7()
    const hi = uuidv7()
    for (const id of [hi, lo]) {
      await w.db.admin`
        INSERT INTO idt.body (body_id, customer_id, kind_key, name, state, archived_at, created_by_kind, updated_by_kind)
        VALUES (${id}::uuid, ${w.db.customerId}::uuid, 'referat', 'Gleicher Name', 'archived', now(), 'system', 'system')`
      await seedGrant(w.db.admin, w.db.customerId, { bodyId: id, personId: p, key: 'member' })
    }
    const aa = uuidv7()
    await w.db.admin`INSERT INTO idt.body (body_id, customer_id, kind_key, name, created_by_kind, updated_by_kind) VALUES (${aa}::uuid, ${w.db.customerId}::uuid, 'referat', 'Aaa zuerst', 'system', 'system')`
    await seedGrant(w.db.admin, w.db.customerId, { bodyId: aa, personId: p, key: 'member' })
    const first = ids(await bodiesOfPerson(w.db.app, w.db.customerId, { personId: p }))
    expect(first).toEqual([aa, ...[lo, hi].sort()])
    expect(ids(await bodiesOfPerson(w.db.app, w.db.customerId, { personId: p }))).toEqual(first)
  })

  it('the subject may be the identity provider subject as well as the person id', async () => {
    const bySub = await bodiesOfPerson(w.db.app, w.db.customerId, { sub: 'sub-bob' })
    expect(ids(bySub)).toEqual([w.bodyA])
    expect(await bodiesOfPerson(w.db.app, w.db.customerId, { sub: 'sub-nobody' })).toEqual([])
  })

  it('a disabled person has no list; the same grants on an active twin do', async () => {
    const off = await person('sub-off')
    const on = await person('sub-on')
    for (const p of [off, on]) await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyA, personId: p, key: 'member' })
    await w.db.admin`UPDATE idt.person SET account_state = 'disabled', disabled_at = now() WHERE person_id = ${off}::uuid`
    expect(await bodiesOfPerson(w.db.app, w.db.customerId, { personId: off })).toEqual([])
    expect(ids(await bodiesOfPerson(w.db.app, w.db.customerId, { personId: on }))).toEqual([w.bodyA])
  })
})

describe('switcher list: the validity window (database clock, like the PDP)', () => {
  it('an expired grant (state still active) is not listed; the open twin in another body is', async () => {
    const p = await person('sub-expired')
    await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyA, personId: p, key: 'member', validFrom: past(7_200_000), validUntil: past(60_000) })
    await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyB, personId: p, key: 'member', validFrom: past(7_200_000), validUntil: future(3_600_000) })
    expect(ids(await bodiesOfPerson(w.db.app, w.db.customerId, { personId: p }))).toEqual([w.bodyB])
  })

  it('a not-yet-valid grant is not listed; the started twin in another body is', async () => {
    const p = await person('sub-notyet')
    await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyA, personId: p, key: 'member', state: 'scheduled', validFrom: future(3_600_000) })
    await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyB, personId: p, key: 'member', state: 'scheduled', validFrom: past(1000) })
    expect(ids(await bodiesOfPerson(w.db.app, w.db.customerId, { personId: p }))).toEqual([w.bodyB])
  })

  it('a revoked or expired-state grant is not listed', async () => {
    const p = await person('sub-closed')
    const g = await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyA, personId: p, key: 'member' })
    await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyB, personId: p, key: 'member' })
    await w.db.admin`UPDATE idt.authz_grant SET state = 'revoked', revoked_at = now(), revoke_reason = 'manual', revoked_by_kind = 'system' WHERE grant_id = ${g}::uuid`
    expect(ids(await bodiesOfPerson(w.db.app, w.db.customerId, { personId: p }))).toEqual([w.bodyB])
  })
})

describe('switcher list: a retired role confers nothing (as in the PDP)', () => {
  it('a grant of a retired role does not list its body; the same grant lists it again once the role is active', async () => {
    const p = await person('sub-retired-role')
    await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyA, personId: p, key: 'marketing' })
    expect(ids(await bodiesOfPerson(w.db.app, w.db.customerId, { personId: p }))).toEqual([w.bodyA])
    await w.db.admin`UPDATE idt.role SET state = 'retired' WHERE role_key = 'marketing'`
    try {
      expect(await bodiesOfPerson(w.db.app, w.db.customerId, { personId: p })).toEqual([])
    } finally {
      await w.db.admin`UPDATE idt.role SET state = 'active' WHERE role_key = 'marketing'`
    }
    expect(ids(await bodiesOfPerson(w.db.app, w.db.customerId, { personId: p }))).toEqual([w.bodyA])
  })
})

describe('tenant context', () => {
  it('the same subject in another customer lists that customer\'s bodies only', async () => {
    const sub = 'sub-shared-scope'
    const p1 = uuidv7()
    const p2 = uuidv7()
    await insertPerson(w.db.admin, w.db.customerId, p1, sub)
    await insertPerson(w2.db.admin, w2.db.customerId, p2, sub)
    await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyA, personId: p1, key: 'member' })
    await seedGrant(w2.db.admin, w2.db.customerId, { bodyId: w2.bodyB, personId: p2, key: 'member' })
    expect(ids(await bodiesOfPerson(w.db.app, w.db.customerId, { sub }))).toEqual([w.bodyA])
    expect(ids(await bodiesOfPerson(w2.db.app, w2.db.customerId, { sub }))).toEqual([w2.bodyB])
  })

  it('another customer id on the same database sees nothing (row level security binds the app role)', async () => {
    expect(ids(await list('alice')).length).toBeGreaterThan(0)
    expect(await bodiesOfPerson(w.db.app, w2.db.customerId, { personId: w.persons.alice! })).toEqual([])
    expect(await orgUnitsOfPerson(w.db.app, w2.db.customerId, { personId: w.persons.alice! })).toEqual([])
  })
})

describe('switcher list: a customer-level role confers authority in the verwaltung only (as in the PDP)', () => {
  it('a customer-level role held in a non-verwaltung body lists nothing; the same role in the verwaltung lists it', async () => {
    const p = await person('sub-customer-role')
    await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyA, personId: p, key: 'it_admin' })
    expect(await bodiesOfPerson(w.db.app, w.db.customerId, { personId: p })).toEqual([])
    await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.verwaltung, personId: p, key: 'it_admin' })
    expect(ids(await bodiesOfPerson(w.db.app, w.db.customerId, { personId: p }))).toEqual([w.verwaltung])
    // a capability grant carries no scope level: it lists its body wherever it sits
    await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyB, personId: p, key: 'idt.body.read', kind: 'capability' })
    expect(ids(await bodiesOfPerson(w.db.app, w.db.customerId, { personId: p })).sort()).toEqual([w.bodyB, w.verwaltung].sort())
  })
})

describe('unit variant: orgUnitsOfPerson', () => {
  it('lists the units the person\'s grants name as resource kind org_unit, and only those', async () => {
    const u1 = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'Ausschuss Eins')
    const u2 = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'Ausschuss Zwei')
    const u3 = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyB, 'Ausschuss Drei')
    const p = await person('sub-unit-lister')
    await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyA, personId: p, key: 'member', resource: { kind: 'org_unit', id: u1 } })
    await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyB, personId: p, key: 'member', resource: { kind: 'org_unit', id: u3 } })
    const units = await orgUnitsOfPerson(w.db.app, w.db.customerId, { personId: p })
    expect(units.map((u) => u.orgUnitId).sort()).toEqual([u1, u3].sort())
    expect(units.find((u) => u.orgUnitId === u1)).toEqual({ orgUnitId: u1, bodyId: w.bodyA, kindKey: 'council', name: 'Ausschuss Eins' })
    expect(units.map((u) => u.orgUnitId)).not.toContain(u2)
    // filtered to one body
    expect((await orgUnitsOfPerson(w.db.app, w.db.customerId, { personId: p }, w.bodyA)).map((u) => u.orgUnitId)).toEqual([u1])
    // a unit-scoped person is also a person of the body (the switcher lists the body)
    expect(ids(await bodiesOfPerson(w.db.app, w.db.customerId, { personId: p })).sort()).toEqual([w.bodyA, w.bodyB].sort())
  })

  it('a grant that names a unit of ANOTHER body than the grant\'s own is not listed (the unit must belong to the grant\'s body)', async () => {
    const uB = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyB, 'Fremdes Gremium')
    const uA = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'Eigenes Gremium')
    const p = await person('sub-unit-cross')
    await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyA, personId: p, key: 'member', resource: { kind: 'org_unit', id: uB } })
    expect(await orgUnitsOfPerson(w.db.app, w.db.customerId, { personId: p })).toEqual([])
    await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyA, personId: p, key: 'member', resource: { kind: 'org_unit', id: uA } })
    expect((await orgUnitsOfPerson(w.db.app, w.db.customerId, { personId: p })).map((u) => u.orgUnitId)).toEqual([uA])
  })

  it('a grant that names another resource kind is not a unit grant, even when the id is a real unit of the same body', async () => {
    const u = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'Anderer Ressourcentyp')
    const p = await person('sub-unit-otherkind')
    await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyA, personId: p, key: 'protocol_taker', source: 'meeting_role', resource: { kind: 'meeting', id: u }, validUntil: future(3_600_000) })
    expect(await orgUnitsOfPerson(w.db.app, w.db.customerId, { personId: p })).toEqual([])
    await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyA, personId: p, key: 'member', resource: { kind: 'org_unit', id: u } })
    expect((await orgUnitsOfPerson(w.db.app, w.db.customerId, { personId: p })).map((x) => x.orgUnitId)).toEqual([u])
  })

  it('a body-wide grant and a grant naming a meeting list no unit; an expired unit grant lists none', async () => {
    const u = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'Abgelaufen')
    const p = await person('sub-unit-none')
    await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyA, personId: p, key: 'member' })
    await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyA, personId: p, key: 'protocol_taker', source: 'meeting_role', resource: { kind: 'meeting', id: uuidv7() }, validUntil: future(3_600_000) })
    await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyA, personId: p, key: 'member', resource: { kind: 'org_unit', id: u }, validFrom: past(7_200_000), validUntil: past(60_000) })
    expect(await orgUnitsOfPerson(w.db.app, w.db.customerId, { personId: p })).toEqual([])
  })
})


describe('unit variant: the live-grant predicate, one condition at a time (each deny paired with a live twin)', () => {
  const unitGrant = (p: string, bodyId: string, unit: string, o: Record<string, unknown> = {}) =>
    seedGrant(w.db.admin, w.db.customerId, { bodyId, personId: p, key: 'member', resource: { kind: 'org_unit', id: unit }, ...o })
  const unitIds = async (p: string) => (await orgUnitsOfPerson(w.db.app, w.db.customerId, { personId: p })).map((u) => u.orgUnitId)

  it('a not-yet-valid unit grant is not listed; the started twin is', async () => {
    const later = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'Spaeter')
    const started = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'Gestartet')
    const p = await person('sub-unit-notyet')
    await unitGrant(p, w.bodyA, later, { state: 'scheduled', validFrom: future(3_600_000) })
    await unitGrant(p, w.bodyA, started, { state: 'scheduled', validFrom: past(1000) })
    expect(await unitIds(p)).toEqual([started])
  })

  it('a revoked unit grant is not listed; the active twin is', async () => {
    const closed = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'Widerrufen')
    const open = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'Offen')
    const p = await person('sub-unit-revoked')
    const g = await unitGrant(p, w.bodyA, closed)
    await unitGrant(p, w.bodyA, open)
    await w.db.admin`UPDATE idt.authz_grant SET state = 'revoked', revoked_at = now(), revoke_reason = 'manual', revoked_by_kind = 'system' WHERE grant_id = ${g}::uuid`
    expect(await unitIds(p)).toEqual([open])
  })

  it('a unit grant of a retired role is not listed; it is again once the role is active', async () => {
    const u = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'Alte Rolle')
    const p = await person('sub-unit-retired-role')
    await unitGrant(p, w.bodyA, u, { key: 'marketing' })
    expect(await unitIds(p)).toEqual([u])
    await w.db.admin`UPDATE idt.role SET state = 'retired' WHERE role_key = 'marketing'`
    try {
      expect(await unitIds(p)).toEqual([])
    } finally {
      await w.db.admin`UPDATE idt.role SET state = 'active' WHERE role_key = 'marketing'`
    }
    expect(await unitIds(p)).toEqual([u])
  })

  it('a customer-level role naming a unit outside the verwaltung lists nothing', async () => {
    const u = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'Kundenrolle')
    const v = await insertOrgUnit(w.db.admin, w.db.customerId, w.verwaltung, 'Verwaltungseinheit')
    const p = await person('sub-unit-customer-role')
    await unitGrant(p, w.bodyA, u, { key: 'it_admin' })
    expect(await unitIds(p)).toEqual([])
    await unitGrant(p, w.verwaltung, v, { key: 'it_admin' })
    expect(await unitIds(p)).toEqual([v])
  })
})
