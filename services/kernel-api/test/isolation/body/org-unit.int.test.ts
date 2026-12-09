// TASK-115 (TRD-068): the shared organisational-unit check over a real PG18 kernel database. A person whose
// only grant is on ONE unit reaches that unit and nothing else: no sibling unit, no council-level read or
// write. Built on decide(); every deny is paired with an allow in the same data.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { assertSameUnit, decideInOrgUnit, mayActInOrgUnit, OrgUnitAccessError } from '../../../src/authz/orgunit/index.ts'
import { GrantError } from '../../../src/authz/errors.ts'
import { issueGrant, type GrantDeps, type Granter } from '../../../src/authz/grants.ts'
import { decide } from '../../../src/authz/pdp.ts'
import { pdpWriteAuthorizer } from '../../../src/authz/write-authorizer.ts'
import { BodiesError } from '../../../src/bodies/errors.ts'
import { createBodiesService } from '../../../src/bodies/service.ts'
import { uuidv7 } from '../../authz/db.ts'
import { buildWorld, makeRegistry, seedGrant, type World } from '../../authz/world.ts'
import { insertOrgUnit } from './harness.ts'

let w: World
let w2: World
let u1: string
let u2: string
let u3: string
let foreignUnit: string
let vUnit: string
const reg = makeRegistry(['publishing', 'votes', 'board', 'calendar', 'finance'])
const svc = createBodiesService({ authorizer: pdpWriteAuthorizer(reg.read) })

beforeAll(async () => {
  w = await buildWorld('borg', undefined, ['unitonly', 'bodyadmin', 'badmin', 'nobody', 'readonly', 'unitca', 'plainca', 'target'])
  w2 = await buildWorld('borg2', undefined, ['other'])
  u1 = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'Ausschuss Eins')
  u2 = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'Ausschuss Zwei')
  u3 = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyB, 'Ausschuss Drei')
  foreignUnit = await insertOrgUnit(w2.db.admin, w2.db.customerId, w2.bodyA, 'Fremder Ausschuss')
  const g = (bodyId: string, who: string, key: string, o: Record<string, unknown> = {}) => seedGrant(w.db.admin, w.db.customerId, { bodyId, personId: w.persons[who]!, key, ...o })
  await g(w.bodyA, 'unitonly', 'body_admin', { resource: { kind: 'org_unit', id: u1 } })
  await g(w.bodyA, 'bodyadmin', 'body_admin')
  await g(w.bodyB, 'badmin', 'body_admin')
  vUnit = await insertOrgUnit(w.db.admin, w.db.customerId, w.verwaltung, 'Verwaltungseinheit')
  await g(w.verwaltung, 'unitca', 'council_admin', { resource: { kind: 'org_unit', id: vUnit } })
  await g(w.verwaltung, 'plainca', 'council_admin')
  await g(w.bodyA, 'readonly', 'idt.body.read', { kind: 'capability', resource: { kind: 'org_unit', id: u1 } })
}, 240_000)
afterAll(async () => {
  await Promise.allSettled([w?.db.close(), w2?.db.close()])
})

const check = (who: string, bodyId: string, orgUnitId: string, capability = 'idt.structure.manage') =>
  decideInOrgUnit(w.db.app, reg.read, { customerId: w.db.customerId, subject: { personId: w.persons[who]! }, bodyId, orgUnitId, capability })
const ctxOf = (who: string) => ({ sql: w.db.app, customerId: w.db.customerId, actor: { kind: 'person' as const, id: w.persons[who]! } })
const bodyName = async (id: string) => (await w.db.admin<{ name: string }[]>`SELECT name FROM idt.body WHERE body_id = ${id}::uuid`)[0]!.name

describe('a person whose only grant is on one unit', () => {
  it('may act in that unit (allow) ...', async () => {
    const d = await check('unitonly', w.bodyA, u1)
    expect(d).toMatchObject({ allow: true, reason: 'granted' })
    expect(d.grantIds).toHaveLength(1)
    expect(await mayActInOrgUnit(w.db.app, reg.read, { customerId: w.db.customerId, subject: { personId: w.persons.unitonly! }, bodyId: w.bodyA, orgUnitId: u1, capability: 'idt.structure.manage' })).toBe(true)
  })

  it('... and is denied in a sibling unit of the same body', async () => {
    expect(await check('unitonly', w.bodyA, u2)).toEqual({ allow: false, reason: 'no_grant', grantIds: [] })
  })

  it('is denied on the council level: the body-level decision and a real body write both refuse, and nothing changes', async () => {
    const before = await bodyName(w.bodyA)
    const body = await decide(w.db.app, reg.read, { customerId: w.db.customerId, subject: { personId: w.persons.unitonly! }, bodyId: w.bodyA, capability: 'idt.structure.manage' })
    expect(body).toEqual({ allow: false, reason: 'no_grant', grantIds: [] })
    const err = await svc.updateBody(ctxOf('unitonly'), w.bodyA, { name: 'Umbenannt durch Einheit' }).then(() => null, (e: unknown) => e)
    expect(err).toBeInstanceOf(BodiesError)
    expect((err as BodiesError).code).toBe('FORBIDDEN')
    expect(await bodyName(w.bodyA)).toBe(before)
    // the twin holding the same role body-wide may write there
    await svc.updateBody(ctxOf('bodyadmin'), w.bodyA, { name: 'Umbenannt durch Gremium' })
    expect(await bodyName(w.bodyA)).toBe('Umbenannt durch Gremium')
  })

  it('has no cross-unit READ: a unit-scoped read capability reads its own unit, not the sibling, not the body', async () => {
    expect(await check('readonly', w.bodyA, u1, 'idt.body.read')).toMatchObject({ allow: true })
    expect(await check('readonly', w.bodyA, u2, 'idt.body.read')).toMatchObject({ allow: false, reason: 'no_grant' })
    const body = await decide(w.db.app, reg.read, { customerId: w.db.customerId, subject: { personId: w.persons.readonly! }, bodyId: w.bodyA, capability: 'idt.body.read' })
    expect(body.allow).toBe(false)
  })

  it('has nothing in the other body, with or without a unit named', async () => {
    expect(await check('unitonly', w.bodyB, u3)).toMatchObject({ allow: false })
    expect(await check('unitonly', w.bodyB, u1)).toEqual({ allow: false, reason: 'org_unit_not_in_body', grantIds: [] })
  })
})

describe('the unit must belong to the body and the customer (proved before the decision)', () => {
  it('a body-wide admin reaches every unit of ITS body (allow) and no unit of another body (deny)', async () => {
    expect((await check('bodyadmin', w.bodyA, u1)).allow).toBe(true)
    expect((await check('bodyadmin', w.bodyA, u2)).allow).toBe(true)
    expect(await check('bodyadmin', w.bodyA, u3)).toEqual({ allow: false, reason: 'org_unit_not_in_body', grantIds: [] })
  })

  it('the same holds the other way round: the admin of B reaches B\'s unit, not A\'s', async () => {
    expect((await check('badmin', w.bodyB, u3)).allow).toBe(true)
    expect(await check('badmin', w.bodyB, u1)).toMatchObject({ allow: false, reason: 'org_unit_not_in_body' })
  })

  it('another customer\'s unit id and an unknown id are refused with the same reason', async () => {
    expect(await check('bodyadmin', w.bodyA, foreignUnit)).toEqual({ allow: false, reason: 'org_unit_not_in_body', grantIds: [] })
    expect(await check('bodyadmin', w.bodyA, uuidv7())).toEqual({ allow: false, reason: 'org_unit_not_in_body', grantIds: [] })
  })

  it('a person with no grant is refused on a real unit of the body', async () => {
    expect(await check('nobody', w.bodyA, u1)).toEqual({ allow: false, reason: 'no_grant', grantIds: [] })
  })
})

describe('assertSameUnit', () => {
  const input = (who: string, bodyId: string, orgUnitId: string) => ({ customerId: w.db.customerId, subject: { personId: w.persons[who]! }, bodyId, orgUnitId, capability: 'idt.structure.manage' })
  it('resolves for the unit the person holds', async () => {
    await expect(assertSameUnit(w.db.app, reg.read, input('unitonly', w.bodyA, u1))).resolves.toBeUndefined()
  })
  it('throws OrgUnitAccessError with the reason for a sibling unit and for a unit of another body', async () => {
    const sibling = await assertSameUnit(w.db.app, reg.read, input('unitonly', w.bodyA, u2)).then(() => null, (e: unknown) => e)
    expect(sibling).toBeInstanceOf(OrgUnitAccessError)
    expect((sibling as OrgUnitAccessError).reason).toBe('no_grant')
    const other = await assertSameUnit(w.db.app, reg.read, input('bodyadmin', w.bodyA, u3)).then(() => null, (e: unknown) => e)
    expect(other).toBeInstanceOf(OrgUnitAccessError)
    expect((other as OrgUnitAccessError).reason).toBe('org_unit_not_in_body')
  })
})

describe('a customer-level role that names one unit is not customer-wide authority', () => {
  const NOW = () => Math.floor(Date.now() / 1000)
  const deps: GrantDeps = { enabledModules: reg.read }
  const claims = (sub: string): Granter => ({ kind: 'person', claims: { sub, acr: 'loa2', auth_time: NOW() - 10 } })
  const issue = (sub: string) => issueGrant(w.db.app, deps, w.db.customerId, claims(sub), { bodyId: w.bodyA, subjectPersonId: w.persons.target!, grantKind: 'role', key: 'member', granterRole: 'council_admin' })
  const rows = async () => Number((await w.db.admin`SELECT count(*)::int AS n FROM idt.authz_grant WHERE subject_person_id = ${w.persons.target!}::uuid`)[0]!.n)

  it('a council_admin whose only grant names one verwaltung unit cannot issue a grant in a body; nothing is written', async () => {
    const before = await rows()
    const e = await issue('sub-unitca').then(() => null, (err: unknown) => err)
    expect(e).toBeInstanceOf(GrantError)
    expect((e as GrantError).code).toBe('forbidden')
    expect(await rows()).toBe(before)
  })

  it('the decision and the grant service agree: the unit-scoped admin has no grant.manage in the body, the standing council_admin does and issues', async () => {
    expect((await decide(w.db.app, reg.read, { customerId: w.db.customerId, subject: { personId: w.persons.unitca! }, bodyId: w.bodyA, capability: 'idt.grant.manage' })).allow).toBe(false)
    const before = await rows()
    const g = await issue('sub-plainca')
    expect(g.state).toBe('active')
    expect(await rows()).toBe(before + 1)
  })

  it('the unit-scoped admin still acts in the unit it names (the unit check allows it)', async () => {
    expect(await check('unitca', w.verwaltung, vUnit, 'idt.structure.manage')).toMatchObject({ allow: true })
  })
})
