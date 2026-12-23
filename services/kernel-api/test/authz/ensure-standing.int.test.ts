// ensurePerson binding a sign-in to an invited person: when that person already holds a privileged office or grant, the binding is handled
// like giving it directly. It asks for the fresh step-up, and a caller who may only invite in the committee is refused. Persons without
// privileged standing are bound as before. HTTP on a real PG18 kernel database; the rows are read from the database.
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../../src/app/build.ts'
import { pdpWriteAuthorizer } from '../../src/authz/write-authorizer.ts'
import { APEX, edge, fakeDeps, tenantRow, world } from '../harness/fakes.ts'
import { ALL_MODULES, buildWorld, dayOffset, insertCustomRole, insertMembership, insertOrgUnit, makeRegistry, seedGrant, type World } from './world.ts'

const HOST = `t.${APEX}`
const NOW = () => Math.floor(Date.now() / 1000)
const PEOPLE = ['ca', 'adm1', 'inv', 'plain']
const PRIV = ['idt.membership.manage']
const ORDINARY = ['gov.meeting.chair']

let w: World
let app: FastifyInstance
let unit: string
const reg = makeRegistry(ALL_MODULES)
const claims = new Map<string, Record<string, unknown>>()
const person = (name: string) => w.persons[name]!
const tok = (name: string) => `tok-${name}`
const fresh = (name: string) => ({ sub: `sub-${name}`, acr: 'loa2', auth_time: NOW() - 20 })

const call = (method: 'POST' | 'PATCH', url: string, who: string, payload: unknown) =>
  app.inject({ method, url, headers: edge(HOST, tok(who), { 'content-type': 'application/json' }), payload: payload as never })
const type = (res: { json(): { type?: string } }) => res.json().type?.replace('urn:gremion:problem:', '')
const stale = async <T>(who: string, fn: () => Promise<T>): Promise<T> => {
  claims.set(tok(who), { sub: `sub-${who}`, acr: 'loa2', auth_time: NOW() - 4000 })
  try {
    return await fn()
  } finally {
    claims.set(tok(who), fresh(who))
  }
}

let n = 0
/** A person who was invited and has not signed in yet. */
const invited = async () => {
  const i = ++n
  const id = (await w.db.admin<{ person_id: string }[]>`
    INSERT INTO idt.person (customer_id, display_name, email, pseudonym, created_by_kind, updated_by_kind)
    VALUES (${w.db.customerId}::uuid, ${`Gast ${i}`}, ${`gast${i}@example.test`}, ${`p_gast${i}`}, 'system', 'system') RETURNING person_id::text`)[0]!.person_id
  return { id, body: { idpSubject: `sub-gast-${i}`, displayName: `Gast ${i}`, email: `gast${i}@example.test` } }
}
type Invited = Awaited<ReturnType<typeof invited>>
const ensure = (who: string, p: Invited, inUnit = true) => call('POST', '/api/v1/persons/ensure', who, { ...p.body, ...(inUnit ? { orgUnitId: unit } : {}) })
const row = async (p: Invited) => (await w.db.admin`SELECT idp_subject AS subject, account_state AS state FROM idt.person WHERE person_id = ${p.id}::uuid`)[0]
const outbox = async () => Number((await w.db.admin`SELECT count(*)::int AS n FROM idt.outbox`)[0]!.n)
/** Gives the invited person an office of the committee whose bundle holds `keys`. */
const office = async (p: Invited, keys: string[], startsIn = -1): Promise<string> => {
  const seat = (await call('POST', `/api/v1/bodies/${w.bodyA}/seats`, 'ca', { orgUnitId: unit, title: `Amt ${++n}`, seatKind: 'office', fillMode: 'appointment', voting: false })).json().id as string
  expect((await call('PATCH', `/api/v1/seats/${seat}`, 'ca', { capabilityKeys: keys })).statusCode).toBe(200)
  const t = await call('POST', `/api/v1/seats/${seat}/tenures`, 'ca', { personId: p.id, startsOn: await dayOffset(w.db.admin, startsIn), source: 'appointment' })
  expect(t.statusCode, t.body).toBe(201)
  return t.json().id as string
}
const untouched = async (p: Invited, request: () => ReturnType<typeof ensure>, expected: [number, string]) => {
  const before = await outbox()
  const r = await request()
  expect([r.statusCode, type(r)]).toEqual(expected)
  expect(await row(p)).toEqual({ subject: null, state: 'invited' })
  expect(await outbox()).toBe(before)
  return r
}
const bound = async (p: Invited, r: Awaited<ReturnType<typeof ensure>>) => {
  expect(r.statusCode, r.body).toBe(200)
  expect(await row(p)).toEqual({ subject: p.body.idpSubject, state: 'active' })
}
const STEP_UP: [number, string] = [401, 'insufficient-user-authentication']
const REFUSED: [number, string] = [403, 'unit-scope']

beforeAll(async () => {
  w = await buildWorld('ensurestanding', undefined, PEOPLE)
  unit = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'committee', 'Haushalt')
  await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.verwaltung, personId: person('ca'), key: 'council_admin' })
  await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyA, personId: person('adm1'), key: 'body_admin', resource: { kind: 'org_unit', id: unit } })
  await insertCustomRole(w.db.admin, w.db.customerId, 'cr_000000000001', { owner: unit, capabilityKeys: ['idt.invite.send'] })
  await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyA, personId: person('inv'), key: 'cr_000000000001', resource: { kind: 'org_unit', id: unit } })
  const fw = world()
  fw.tenants.set(w.db.customerId, tenantRow(w.db.customerId, 'ensurestanding'))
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

describe('ensurePerson binding an invited person with privileged standing', () => {
  it('a privileged office: the customer-wide administrator needs the fresh login, with or without a committee named', async () => {
    const p = await invited()
    await office(p, PRIV)
    const r = await untouched(p, () => stale('ca', () => ensure('ca', p)), STEP_UP)
    expect(r.headers['www-authenticate']).toContain('insufficient_user_authentication')
    await untouched(p, () => stale('ca', () => ensure('ca', p, false)), STEP_UP)
    await bound(p, await ensure('ca', p))
  })

  it('a privileged office: a committee administrator, who may give it, needs the fresh login too; a caller who may only invite is refused', async () => {
    const p = await invited()
    await office(p, PRIV)
    await untouched(p, () => ensure('inv', p), REFUSED)
    await untouched(p, () => stale('inv', () => ensure('inv', p)), REFUSED)
    await untouched(p, () => stale('adm1', () => ensure('adm1', p)), STEP_UP)
    await bound(p, await ensure('adm1', p))
    expect(await row(p)).toMatchObject({ state: 'active' })
  })

  it('a privileged office that starts later counts as well', async () => {
    const p = await invited()
    await office(p, PRIV, 10)
    await untouched(p, () => ensure('inv', p), REFUSED)
    await untouched(p, () => stale('ca', () => ensure('ca', p)), STEP_UP)
    expect(await row(p)).toEqual({ subject: null, state: 'invited' })
  })

  it('a privileged right granted directly, in the committee: only a customer-wide administrator, on a fresh login', async () => {
    for (const grant of [{ key: 'body_admin' }, { key: 'idt.membership.manage', kind: 'capability' as const }]) {
      const p = await invited()
      await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyA, personId: p.id, resource: { kind: 'org_unit', id: unit }, ...grant })
      await untouched(p, () => ensure('inv', p), REFUSED)
      await untouched(p, () => ensure('adm1', p), REFUSED)
      await untouched(p, () => stale('ca', () => ensure('ca', p)), STEP_UP)
      await bound(p, await ensure('ca', p))
      expect(await row(p)).toMatchObject({ state: 'active' })
    }
  })

  it('without privileged standing nothing changes: a membership, an ordinary office or an ended privileged one asks for nothing', async () => {
    const member = await invited()
    await insertMembership(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: unit, personId: member.id, validFrom: await dayOffset(w.db.admin, -3) })
    await bound(member, await stale('inv', () => ensure('inv', member)))
    const holder = await invited()
    await office(holder, ORDINARY)
    await bound(holder, await stale('inv', () => ensure('inv', holder)))
    const former = await invited()
    const t = await office(former, PRIV)
    expect((await call('POST', `/api/v1/tenures/${t}/end`, 'ca', { now: true })).statusCode).toBe(200)
    await bound(former, await stale('inv', () => ensure('inv', former)))
    const nobody = await invited()
    await bound(nobody, await stale('ca', () => ensure('ca', nobody, false)))
  })

  it('a caller with no right at all is told so, never asked to sign in again', async () => {
    const p = await invited()
    await office(p, PRIV)
    const r = await untouched(p, () => stale('plain', () => ensure('plain', p)), [403, 'forbidden'])
    expect(r.headers['www-authenticate'] ?? '').not.toContain('insufficient_user_authentication')
  })
})
