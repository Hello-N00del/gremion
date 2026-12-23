// usermgmt U8: the roster routes over HTTP (the real Fastify app, the response contract on) on a real PG18 kernel database made by the
// shipped chain. Review Focus 3 (guardrail escapes: the self-grant fence, reach into another committee, a customer-wide role) and 2
// (removal is immediate: "end now" is dead on the very next decision, derived grants follow the roster row). Every refusal sits beside
// the neighbouring case that must succeed, and asserts the stable problem type.
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../../src/app/build.ts'
import { decideScoped } from '../../src/authz/pdp.ts'
import { pdpWriteAuthorizer } from '../../src/authz/write-authorizer.ts'
import { operatorAuthorizer } from '../../src/bodies/authz.ts'
import { createBodiesService } from '../../src/bodies/service.ts'
import { APEX, edge, fakeDeps, tenantRow, world } from '../harness/fakes.ts'
import { uuidv7 } from './db.ts'
import { ALL_MODULES, buildWorld, dayOffset, insertCustomRole, insertMembership, insertOrgUnit, insertPerson, insertSeat, insertTenure, makeRegistry, originGrants, seedGrant, type World } from './world.ts'

const HOST = `t.${APEX}`
const NOW = () => Math.floor(Date.now() / 1000)
const PEOPLE = ['ca', 'ca2', 'it', 'cap', 'badm', 'adm1', 'adm2', 'plain', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7']

let w: World
let app: FastifyInstance
let unitA: string
let unitB: string
let group: string
const reg = makeRegistry(ALL_MODULES)
const claims = new Map<string, Record<string, unknown>>()
const person = (name: string) => w.persons[name]!
const tok = (name: string) => `tok-${name}`

const call = (method: 'POST' | 'PATCH', url: string, who: string, payload: unknown) =>
  app.inject({ method, url, headers: edge(HOST, tok(who), { 'content-type': 'application/json' }), payload: payload as never })
const post = (url: string, who: string, payload: unknown) => call('POST', url, who, payload)
const patch = (url: string, who: string, payload: unknown) => call('PATCH', url, who, payload)
const type = (res: { json(): { type?: string } }) => res.json().type?.replace('urn:gremion:problem:', '')
const may = async (personId: string, capability: string, unit = unitA) =>
  (await decideScoped(w.db.app, reg.read, { customerId: w.db.customerId, subject: { personId }, capability, scope: { unit } })).allow
const count = async (table: string) => Number((await w.db.admin.unsafe(`SELECT count(*)::int AS n FROM ${table}`))[0]!.n)
const changes = (where: string) => w.db.admin.unsafe(`SELECT change_id::text, kind, before, after, basis_kind, basis_note FROM idt.roster_change WHERE ${where} ORDER BY at, change_id`)
const seatBody = (o: Record<string, unknown> = {}) => ({ orgUnitId: unitA, title: 'Schatzmeister', seatKind: 'office', fillMode: 'appointment', voting: false, ...o })
const placement = (personName: string, o: Record<string, unknown> = {}) => ({ personId: person(personName), orgUnitId: unitA, participationKind: 'elected_member', voting: true, validFrom: '2020-01-01', ...o })

beforeAll(async () => {
  w = await buildWorld('roster', undefined, PEOPLE)
  unitA = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'committee', 'Haushalt')
  unitB = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyB, 'committee', 'Technik')
  group = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'group', 'Garten')
  const g = (bodyId: string, who: string, key: string, resource?: { kind: string; id: string }) =>
    seedGrant(w.db.admin, w.db.customerId, { bodyId, personId: person(who), key, ...(resource ? { resource } : {}) })
  await g(w.verwaltung, 'ca', 'council_admin')
  await g(w.verwaltung, 'ca2', 'council_admin')
  await g(w.verwaltung, 'it', 'it_admin')
  await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.verwaltung, personId: person('cap'), kind: 'capability', key: 'idt.person.manage' })
  await g(w.bodyA, 'badm', 'body_admin')
  await g(w.bodyA, 'adm1', 'body_admin', { kind: 'org_unit', id: unitA })
  await g(w.bodyA, 'adm1', 'body_admin', { kind: 'org_unit', id: group })
  await g(w.bodyB, 'adm2', 'body_admin', { kind: 'org_unit', id: unitB })
  const fw = world()
  fw.tenants.set(w.db.customerId, tenantRow(w.db.customerId, 'roster'))
  fw.domains.set(HOST, w.db.customerId)
  fw.enabled.set(w.db.customerId, ALL_MODULES.map((moduleKey) => ({ moduleKey, semver: '1.0.0' })))
  for (const p of PEOPLE) claims.set(tok(p), { sub: `sub-${p}`, acr: 'loa2', auth_time: NOW() - 20 })
  claims.set('tok-stale', { sub: 'sub-ca', acr: 'loa2', auth_time: NOW() - 4000 })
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

describe('authority: the scope form, as the app asks it', () => {
  it('a customer-wide council admin reaches an ordinary committee; a committee admin reaches their own and is told the reach elsewhere', async () => {
    expect((await post(`/api/v1/bodies/${w.bodyA}/seats`, 'ca', seatBody({ title: 'Amt CA' }))).statusCode).toBe(201)
    expect((await post(`/api/v1/bodies/${w.bodyB}/seats`, 'ca', seatBody({ orgUnitId: unitB, title: 'Amt CB' }))).statusCode).toBe(201)
    expect((await post(`/api/v1/bodies/${w.bodyA}/seats`, 'adm1', seatBody({ title: 'Amt A1' }))).statusCode).toBe(201)
    const other = await post(`/api/v1/bodies/${w.bodyB}/seats`, 'adm1', seatBody({ orgUnitId: unitB, title: 'Amt A1B' }))
    expect([other.statusCode, type(other)]).toEqual([403, 'unit-scope'])
    const none = await post(`/api/v1/bodies/${w.bodyA}/seats`, 'plain', seatBody())
    expect([none.statusCode, type(none)]).toEqual([403, 'forbidden'])
  })
  it('a bare customer-level capability in the administration body is no customer-wide authority; a role in it is', async () => {
    const body = { idpSubject: 'sub-new-1', displayName: 'Neu Eins', email: 'neu1@example.test' }
    const bare = await post('/api/v1/persons/ensure', 'cap', body)
    expect([bare.statusCode, type(bare)]).toEqual([403, 'forbidden'])
    expect((await post('/api/v1/persons/ensure', 'ca', body)).statusCode).toBe(201)
  })
  it('the first committee of a body: a customer-wide admin creates it, a committee admin does not', async () => {
    const mk = (who: string) => post(`/api/v1/bodies/${w.bodyB}/org-units`, who, { kindKey: 'committee', name: `Wurzel ${who}`, appUnitId: uuidv7() })
    expect((await mk('ca')).statusCode).toBe(201)
    expect((await mk('adm2')).statusCode).toBe(403)
  })
})

describe('ensurePerson', () => {
  it('creates an active person (201), is idempotent by subject (200), and an erased person is replaced by a new one', async () => {
    const b = { idpSubject: 'sub-ens-1', displayName: 'Ens Eins', email: 'ens1@example.test' }
    const first = await post('/api/v1/persons/ensure', 'ca', b)
    expect(first.statusCode).toBe(201)
    expect(first.json()).toMatchObject({ accountState: 'active', created: true })
    const again = await post('/api/v1/persons/ensure', 'ca', b)
    expect([again.statusCode, again.json().created, again.json().personId]).toEqual([200, false, first.json().personId])
    expect(Number((await w.db.admin`SELECT count(*)::int AS n FROM idt.person WHERE idp_subject = 'sub-ens-1'`)[0]!.n)).toBe(1)
    await w.db.admin`UPDATE idt.person SET account_state = 'erased', erased_at = now(), erasure_trigger_kind = 'admin_erasure', display_name = NULL, email = NULL, idp_subject = NULL WHERE person_id = ${first.json().personId}::uuid`
    const fresh = await post('/api/v1/persons/ensure', 'ca', b)
    expect([fresh.statusCode, fresh.json().created]).toEqual([201, true])
    expect(fresh.json().personId).not.toBe(first.json().personId)
  })
  it('an invited person (by e-mail) is activated with the subject; an e-mail of another account is a conflict', async () => {
    const invited = await w.db.admin<{ person_id: string }[]>`
      INSERT INTO idt.person (customer_id, display_name, email, pseudonym, created_by_kind, updated_by_kind) VALUES (${w.db.customerId}::uuid, 'Eingeladen', 'inv1@example.test', 'p_inv1', 'system', 'system') RETURNING person_id::text`
    const act = await post('/api/v1/persons/ensure', 'ca', { idpSubject: 'sub-inv-1', displayName: 'Eingeladen', email: 'INV1@example.test' })
    expect([act.statusCode, act.json().personId, act.json().created]).toEqual([200, invited[0]!.person_id, false])
    expect((await w.db.admin`SELECT account_state, idp_subject FROM idt.person WHERE person_id = ${invited[0]!.person_id}::uuid`)[0]).toEqual({ account_state: 'active', idp_subject: 'sub-inv-1' })
    const clash = await post('/api/v1/persons/ensure', 'ca', { idpSubject: 'sub-other', displayName: 'Anders', email: 'inv1@example.test' })
    expect(clash.statusCode).toBe(409)
  })
  it('a committee admin ensures into their own committee only (idt.invite.send in the committee); a person never ensures their own account into a committee', async () => {
    const b = (n: number, o: Record<string, unknown> = {}) => ({ idpSubject: `sub-unit-${n}`, displayName: `Unit ${n}`, email: `unit${n}@example.test`, ...o })
    expect((await post('/api/v1/persons/ensure', 'adm1', b(1, { orgUnitId: unitA }))).statusCode).toBe(201)
    const far = await post('/api/v1/persons/ensure', 'adm1', b(2, { orgUnitId: unitB }))
    expect([far.statusCode, type(far)]).toEqual([403, 'unit-scope'])
    expect((await post('/api/v1/persons/ensure', 'adm1', b(3))).statusCode).toBe(403)
    const self = await post('/api/v1/persons/ensure', 'adm1', { idpSubject: 'sub-adm1', displayName: 'Ich', email: 'adm1@example.test', orgUnitId: unitA })
    expect([self.statusCode, type(self)]).toEqual([403, 'self-grant'])
  })
})

describe('committees', () => {
  it('createOrgUnit mints with the given v7 id and the app id; a duplicate app id is a conflict; a committee admin creates a child of theirs only', async () => {
    const appId = uuidv7()
    const id = uuidv7()
    const r = await post(`/api/v1/bodies/${w.bodyA}/org-units`, 'ca', { kindKey: 'committee', name: 'Neu', appUnitId: appId, orgUnitId: id, parentOrgUnitId: unitA })
    expect([r.statusCode, r.json().id]).toEqual([201, id])
    expect((await w.db.admin`SELECT app_unit_id::text AS a FROM idt.org_unit WHERE org_unit_id = ${id}::uuid`)[0]!.a).toBe(appId)
    expect((await post(`/api/v1/bodies/${w.bodyA}/org-units`, 'ca', { kindKey: 'committee', name: 'Doppelt', appUnitId: appId })).statusCode).toBe(409)
    expect((await post(`/api/v1/bodies/${w.bodyA}/org-units`, 'ca', { kindKey: 'committee', name: 'V4', appUnitId: uuidv7(), orgUnitId: '0192f0c1-2b3c-4d4e-8f00-000000000001' })).statusCode).toBe(400)
    expect((await post(`/api/v1/bodies/${w.bodyA}/org-units`, 'adm1', { kindKey: 'committee', name: 'Kind', appUnitId: uuidv7(), parentOrgUnitId: unitA })).statusCode).toBe(201)
    const far = await post(`/api/v1/bodies/${w.bodyB}/org-units`, 'adm1', { kindKey: 'committee', name: 'Fremd', appUnitId: uuidv7(), parentOrgUnitId: unitB })
    expect([far.statusCode, type(far)]).toEqual([403, 'unit-scope'])
  })
  it('a committee is moved under another one only by someone who has the authority over that parent too', async () => {
    const child = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'committee', 'Kind')
    const parent = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'committee', 'Eltern')
    await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyA, personId: person('p7'), key: 'body_admin', resource: { kind: 'org_unit', id: child } })
    const denied = await patch(`/api/v1/org-units/${child}`, 'p7', { parentOrgUnitId: parent })
    expect([denied.statusCode, type(denied)]).toEqual([403, 'unit-scope'])
    expect((await patch(`/api/v1/org-units/${child}`, 'ca', { parentOrgUnitId: parent })).statusCode).toBe(200)
  })
  it('updateOrgUnit renames; archiving ends every live membership and tenure now, retires the seats, and leaves no derived grant', async () => {
    const unit = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'committee', 'Auslaufend')
    expect((await patch(`/api/v1/org-units/${unit}`, 'ca', { name: 'Auslaufend 2' })).statusCode).toBe(200)
    const m = await insertMembership(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: unit, personId: person('p1'), validFrom: await dayOffset(w.db.admin, -30) })
    await insertCustomRole(w.db.admin, w.db.customerId, 'ofc_0a0a0a0a0a0a', { owner: unit, capabilityKeys: ['gov.nonpublic.read'] })
    const seat = await insertSeat(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: unit, title: 'Alt', conferredRoleKey: 'ofc_0a0a0a0a0a0a' })
    const t = await insertTenure(w.db.admin, w.db.customerId, { bodyId: w.bodyA, seatId: seat, personId: person('p2'), startsOn: await dayOffset(w.db.admin, -30) })
    expect(await may(person('p1'), 'idt.members.view', unit)).toBe(true)
    const done = await patch(`/api/v1/org-units/${unit}`, 'ca', { state: 'archived' })
    expect(done.statusCode, done.body).toBe(200)
    expect(await may(person('p1'), 'idt.members.view', unit)).toBe(false)
    expect((await originGrants(w.db.admin, { membershipId: m })).map((x) => x.state)).toEqual(['revoked'])
    expect((await originGrants(w.db.admin, { tenureId: t })).map((x) => x.state)).toEqual(['revoked'])
    expect((await w.db.admin`SELECT state FROM idt.org_unit WHERE org_unit_id = ${unit}::uuid`)[0]!.state).toBe('archived')
    expect((await w.db.admin`SELECT state FROM idt.seat WHERE seat_id = ${seat}::uuid`)[0]!.state).toBe('retired')
    expect((await w.db.admin`SELECT ended_at IS NOT NULL AS dead FROM idt.membership WHERE membership_id = ${m}::uuid`)[0]!.dead).toBe(true)
    expect((await changes(`tenure_id = '${t}'::uuid`)).map((c) => c.kind)).toEqual(['office_end'])
  })
  it('memberRoleKey: a group names the role its ordinary members get; the grants are re-derived at once; an invalid role, or a non-group, is unit_member_role_invalid', async () => {
    const role = await post('/api/v1/roles', 'adm1', { unitId: group, labelDe: 'Gaertner', labelEn: 'Gardener', capabilityKeys: ['brd.card.be_assigned'] })
    expect(role.statusCode, role.body).toBe(201)
    const key = role.json().roleKey as string
    const m = await insertMembership(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: group, personId: person('p3'), kind: 'initiative_member', voting: false, validFrom: await dayOffset(w.db.admin, -3) })
    expect((await originGrants(w.db.admin, { membershipId: m })).map((x) => x.role_key)).toEqual(['member'])
    const set = await patch(`/api/v1/org-units/${group}`, 'adm1', { memberRoleKey: key })
    expect(set.statusCode, set.body).toBe(200)
    expect((await originGrants(w.db.admin, { membershipId: m })).filter((x) => x.state === 'active').map((x) => x.role_key)).toEqual([key])
    for (const bad of ['no_such_role', 'ofc_0123456789ab', 'council_admin']) {
      const r = await patch(`/api/v1/org-units/${group}`, 'adm1', { memberRoleKey: bad })
      expect([r.statusCode, type(r)], bad).toEqual([422, 'unit-member-role-invalid'])
    }
    const notGroup = await patch(`/api/v1/org-units/${unitA}`, 'ca', { memberRoleKey: key })
    expect([notGroup.statusCode, type(notGroup)]).toEqual([422, 'unit-member-role-invalid'])
    const back = await patch(`/api/v1/org-units/${group}`, 'adm1', { memberRoleKey: null })
    expect(back.statusCode).toBe(200)
    expect((await originGrants(w.db.admin, { membershipId: m })).filter((x) => x.state === 'active').map((x) => x.role_key)).toEqual(['member'])
  })
  it('a member of a group cannot raise what the members of their own group may do; another admin can', async () => {
    const role = await post('/api/v1/roles', 'ca', { unitId: group, labelDe: 'Mehr', labelEn: 'More', capabilityKeys: ['brd.card.be_assigned', 'brd.card.own', 'files.use', 'newsletter.manage'] })
    expect(role.statusCode, role.body).toBe(201)
    await insertMembership(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: group, personId: person('adm1'), kind: 'initiative_member', voting: false, validFrom: await dayOffset(w.db.admin, 1) })
    const self = await patch(`/api/v1/org-units/${group}`, 'adm1', { memberRoleKey: role.json().roleKey })
    expect([self.statusCode, type(self)]).toEqual([403, 'self-grant'])
    expect((await patch(`/api/v1/org-units/${group}`, 'ca', { memberRoleKey: role.json().roleKey })).statusCode).toBe(200)
    expect((await patch(`/api/v1/org-units/${group}`, 'ca', { memberRoleKey: null })).statusCode).toBe(200)
  })
})

describe('offices', () => {
  let seat: string
  let bundle: string
  it('createSeat creates the office bundle with the seat (owner the committee, the starting set from a built-in role); an office names a committee', async () => {
    const r = await post(`/api/v1/bodies/${w.bodyA}/seats`, 'adm1', seatBody({ title: 'Protokoll', templateKey: 'protocol_taker', graceDays: 7 }))
    expect(r.statusCode, r.body).toBe(201)
    seat = r.json().id
    bundle = r.json().conferredRoleKey
    expect(bundle).toMatch(/^ofc_[0-9a-f]{12}$/)
    const row = (await w.db.admin`SELECT owner_org_unit_id::text AS o, capability_keys, state FROM idt.role WHERE role_key = ${bundle}`)[0]!
    expect([row.o, row.state]).toEqual([unitA, 'active'])
    expect(row.capability_keys).toContain('idt.protocol.write')
    expect((await w.db.admin`SELECT grace_days, conferred_role_key FROM idt.seat WHERE seat_id = ${seat}::uuid`)[0]).toEqual({ grace_days: 7, conferred_role_key: bundle })
    const noUnit = await post(`/api/v1/bodies/${w.bodyA}/seats`, 'adm1', { title: 'X', seatKind: 'office', fillMode: 'appointment', voting: false })
    expect(noUnit.statusCode).toBe(400)
  })
  it('rights only a customer-wide admin hands out cannot start the bundle of a committee admin (admin_reach); the council admin can', async () => {
    const r = await post(`/api/v1/bodies/${w.bodyA}/seats`, 'adm1', seatBody({ title: 'Kasse', templateKey: 'finance' }))
    expect([r.statusCode, type(r)]).toEqual([403, 'admin-reach'])
    expect(await count('idt.seat WHERE title = \'Kasse\'')).toBe(0)
    expect((await post(`/api/v1/bodies/${w.bodyA}/seats`, 'ca', seatBody({ title: 'Kasse', templateKey: 'finance' }))).statusCode).toBe(201)
  })
  it('updateSeat: title and rights; a change of grace period re-derives the open tenure at once; the seat does not move into a committee of someone else', async () => {
    const t = await post(`/api/v1/seats/${seat}/tenures`, 'ca', { personId: person('p4'), startsOn: await dayOffset(w.db.admin, -2), plannedEndOn: await dayOffset(w.db.admin, 5), source: 'appointment' })
    expect(t.statusCode, t.body).toBe(201)
    const tenure = t.json().id as string
    const before = (await originGrants(w.db.admin, { tenureId: tenure })).filter((g) => g.state === 'active')
    expect(before).toHaveLength(1)
    const up = await patch(`/api/v1/seats/${seat}`, 'adm1', { title: 'Protokoll 2', graceDays: 30 })
    expect(up.statusCode, up.body).toBe(200)
    const after = (await originGrants(w.db.admin, { tenureId: tenure })).filter((g) => g.state === 'active')
    expect(after).toHaveLength(1)
    expect(after[0]!.grant_id).not.toBe(before[0]!.grant_id)
    expect(new Date(after[0]!.valid_until!).getTime()).toBeGreaterThan(new Date(before[0]!.valid_until!).getTime())
    const rights = await patch(`/api/v1/seats/${seat}`, 'ca', { capabilityKeys: ['idt.protocol.write', 'gov.nonpublic.read'] })
    expect(rights.statusCode, rights.body).toBe(200)
    expect((await w.db.admin`SELECT capability_keys FROM idt.role WHERE role_key = ${bundle}`)[0]!.capability_keys).toEqual(['gov.nonpublic.read', 'idt.protocol.write'])
    expect(await may(person('p4'), 'idt.protocol.publish')).toBe(false)
    // a seat does not move into a committee of another body
    const far = await patch(`/api/v1/seats/${seat}`, 'adm1', { orgUnitId: unitB })
    expect([far.statusCode, type(far)]).toEqual([403, 'forbidden'])
    expect((await patch(`/api/v1/seats/${seat}`, 'adm1', {})).statusCode).toBe(400)
  })
  it('a role owned by another committee cannot become the bundle of this seat (seat_bundle_invalid, 422, not a 500)', async () => {
    const foreign = await post('/api/v1/roles', 'ca', { unitId: unitB, labelDe: 'Fremd', labelEn: 'Foreign', capabilityKeys: ['gov.nonpublic.read'] })
    const r = await patch(`/api/v1/seats/${seat}`, 'ca', { conferredRoleKey: foreign.json().roleKey })
    expect([r.statusCode, type(r)]).toEqual([422, 'seat-bundle-invalid'])
  })
  it('SELF-GRANT FENCE: the holder of an office, or the person who takes it up tomorrow, cannot add rights to its bundle; another admin can', async () => {
    const mine = await post(`/api/v1/bodies/${w.bodyA}/seats`, 'ca2', seatBody({ title: 'Kasse 2' }))
    const mySeat = mine.json().id as string
    const mineBundle = mine.json().conferredRoleKey as string
    expect((await post(`/api/v1/seats/${mySeat}/tenures`, 'it', { personId: person('ca'), startsOn: await dayOffset(w.db.admin, 1), source: 'appointment' })).statusCode).toBe(201)
    expect((await w.db.admin`SELECT state FROM idt.authz_grant WHERE role_key = ${mineBundle}`)[0]!.state).toBe('scheduled')
    const add = { capabilityKeys: ['gov.nonpublic.read', 'fin.expense.approve'] }
    const self = await patch(`/api/v1/seats/${mySeat}`, 'ca', add)
    expect([self.statusCode, type(self)]).toEqual([403, 'self-grant'])
    const viaRole = await patch(`/api/v1/roles/${mineBundle}`, 'ca', add)
    expect([viaRole.statusCode, type(viaRole)]).toEqual([403, 'self-grant'])
    expect((await patch(`/api/v1/seats/${mySeat}`, 'ca', { capabilityKeys: [] })).statusCode).toBe(200)
    expect((await patch(`/api/v1/seats/${mySeat}`, 'ca2', add)).statusCode).toBe(200)
    // handing the office a richer bundle follows the same rule
    const rich = await post('/api/v1/roles', 'ca2', { unitId: unitA, labelDe: 'Reich', labelEn: 'Rich', capabilityKeys: ['gov.nonpublic.read', 'fin.expense.approve', 'newsletter.manage'] })
    const swap = await patch(`/api/v1/seats/${mySeat}`, 'ca', { conferredRoleKey: rich.json().roleKey })
    expect([swap.statusCode, type(swap)]).toEqual([403, 'self-grant'])
    expect((await patch(`/api/v1/seats/${mySeat}`, 'ca2', { conferredRoleKey: rich.json().roleKey })).statusCode).toBe(200)
  })
})

describe('seats: bundle, committee and holders', () => {
  const grantStructureOnly = (name: string) =>
    seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyA, personId: person(name), kind: 'capability', key: 'idt.structure.manage', resource: { kind: 'org_unit', id: unitA } })
  it('a person with the right over seats but not over bundles changes a seat, not its bundle', async () => {
    await grantStructureOnly('p6')
    const s = await post(`/api/v1/bodies/${w.bodyA}/seats`, 'ca', seatBody({ title: 'Nur Struktur' }))
    const other = await post('/api/v1/roles', 'ca', { unitId: unitA, labelDe: 'Anders', labelEn: 'Other', capabilityKeys: ['gov.nonpublic.read'] })
    expect((await patch(`/api/v1/seats/${s.json().id}`, 'p6', { title: 'Nur Struktur 2' })).statusCode).toBe(200)
    const swap = await patch(`/api/v1/seats/${s.json().id}`, 'p6', { conferredRoleKey: other.json().roleKey })
    expect([swap.statusCode, type(swap)]).toEqual([403, 'forbidden'])
    expect((await patch(`/api/v1/seats/${s.json().id}`, 'p6', { capabilityKeys: ['gov.nonpublic.read'] })).statusCode).toBe(403)
  })
  it('taking a privileged bundle off an occupied seat asks for the fresh step-up like every other change of that bundle', async () => {
    const s = await post(`/api/v1/bodies/${w.bodyA}/seats`, 'ca', seatBody({ title: 'Mit Recht', templateKey: 'finance' }))
    expect((await patch(`/api/v1/seats/${s.json().id}`, 'ca', { capabilityKeys: ['idt.membership.manage', 'gov.nonpublic.read'] })).statusCode).toBe(200)
    const t = await post(`/api/v1/seats/${s.json().id}/tenures`, 'ca', { personId: person('p2'), startsOn: await dayOffset(w.db.admin, -1), source: 'appointment' })
    claims.set(tok('ca'), { sub: 'sub-ca', acr: 'loa2', auth_time: NOW() - 4000 })
    const stale = await patch(`/api/v1/seats/${s.json().id}`, 'ca', { conferredRoleKey: null })
    claims.set(tok('ca'), { sub: 'sub-ca', acr: 'loa2', auth_time: NOW() - 20 })
    expect([stale.statusCode, type(stale)]).toEqual([401, 'insufficient-user-authentication'])
    expect((await originGrants(w.db.admin, { tenureId: t.json().id })).filter((g) => g.state === 'active')).toHaveLength(1)
    expect((await patch(`/api/v1/seats/${s.json().id}`, 'ca', { conferredRoleKey: null })).statusCode).toBe(200)
    expect((await originGrants(w.db.admin, { tenureId: t.json().id })).filter((g) => g.state === 'active' || g.state === 'scheduled')).toHaveLength(0)
  })
  it('a seat moves to another committee of its body together with its bundle only; the holders are re-derived there', async () => {
    const unit2 = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'committee', 'Ausschuss Zwei')
    const s = await post(`/api/v1/bodies/${w.bodyA}/seats`, 'ca', seatBody({ title: 'Umzug', templateKey: 'chair' }))
    const t = await post(`/api/v1/seats/${s.json().id}/tenures`, 'ca', { personId: person('p3'), startsOn: await dayOffset(w.db.admin, -1), source: 'appointment' })
    const bare = await patch(`/api/v1/seats/${s.json().id}`, 'ca', { orgUnitId: unit2 })
    expect([bare.statusCode, type(bare)]).toEqual([422, 'seat-bundle-invalid'])
    const own = await post('/api/v1/roles', 'ca', { unitId: unitA, labelDe: 'Alt', labelEn: 'Old', capabilityKeys: ['gov.nonpublic.read'] })
    const foreign = await patch(`/api/v1/seats/${s.json().id}`, 'ca', { orgUnitId: unit2, conferredRoleKey: own.json().roleKey })
    expect([foreign.statusCode, type(foreign)]).toEqual([422, 'seat-bundle-invalid'])
    const fresh = await post('/api/v1/roles', 'ca', { unitId: unit2, labelDe: 'Neu', labelEn: 'New', capabilityKeys: ['gov.nonpublic.read'] })
    const moved = await patch(`/api/v1/seats/${s.json().id}`, 'ca', { orgUnitId: unit2, conferredRoleKey: fresh.json().roleKey })
    expect(moved.statusCode, moved.body).toBe(200)
    const open = (await originGrants(w.db.admin, { tenureId: t.json().id })).filter((g) => g.state === 'active')
    expect(open.map((g) => [g.role_key, g.resource_id])).toEqual([[fresh.json().roleKey, unit2]])
    // without a holder the seat would silently keep the bundle of the committee it left: refused as well
    const empty = await post(`/api/v1/bodies/${w.bodyA}/seats`, 'ca', seatBody({ title: 'Leer', templateKey: 'chair' }))
    const emptyMove = await patch(`/api/v1/seats/${empty.json().id}`, 'ca', { orgUnitId: unit2 })
    expect([emptyMove.statusCode, type(emptyMove)]).toEqual([422, 'seat-bundle-invalid'])
    expect((await w.db.admin`SELECT org_unit_id::text AS u FROM idt.seat WHERE seat_id = ${empty.json().id}::uuid`)[0]!.u).toBe(unitA)
    const s2 = await post(`/api/v1/bodies/${w.bodyA}/seats`, 'ca', seatBody({ title: 'Ohne Recht' }))
    await w.db.admin`UPDATE idt.seat SET conferred_role_key = NULL WHERE seat_id = ${s2.json().id}::uuid`
    expect((await patch(`/api/v1/seats/${s2.json().id}`, 'ca', { orgUnitId: unit2 })).statusCode).toBe(200)
  })
  it('a hand-over happens on a single-holder seat only, and the source the caller gave is kept unless a holder was really replaced', async () => {
    const single = await post(`/api/v1/bodies/${w.bodyA}/seats`, 'ca', seatBody({ title: 'Einzeln' }))
    const first = await post(`/api/v1/seats/${single.json().id}/tenures`, 'ca', { personId: person('p4'), startsOn: await dayOffset(w.db.admin, -3), source: 'election' })
    expect((await w.db.admin`SELECT source FROM idt.tenure WHERE tenure_id = ${first.json().id}::uuid`)[0]!.source).toBe('election')
    expect((await changes(`tenure_id = '${first.json().id}'::uuid`))[0]!.after).toMatchObject({ source: 'election' })
    const second = await post(`/api/v1/seats/${single.json().id}/tenures`, 'ca', { personId: person('p5'), startsOn: await dayOffset(w.db.admin, 0), source: 'election' })
    expect((await w.db.admin`SELECT source FROM idt.tenure WHERE tenure_id = ${second.json().id}::uuid`)[0]!.source).toBe('succession')
    const multi = await w.db.admin<{ seat_id: string }[]>`
      INSERT INTO idt.seat (customer_id, body_id, org_unit_id, title, seat_kind, fill_mode, holder_cardinality, voting, created_by_kind, updated_by_kind)
      VALUES (${w.db.customerId}::uuid, ${w.bodyA}::uuid, ${unitA}::uuid, 'Mehrere', 'voting_member', 'appointment', 'multiple', false, 'system', 'system') RETURNING seat_id::text`
    const m1 = await post(`/api/v1/seats/${multi[0]!.seat_id}/tenures`, 'ca', { personId: person('p6'), startsOn: await dayOffset(w.db.admin, -3), source: 'delegation' })
    const m2 = await post(`/api/v1/seats/${multi[0]!.seat_id}/tenures`, 'ca', { personId: person('p7'), startsOn: await dayOffset(w.db.admin, -2), source: 'delegation' })
    expect([m1.statusCode, m2.statusCode]).toEqual([201, 201])
    expect((await w.db.admin`SELECT source, ended_on FROM idt.tenure WHERE seat_id = ${multi[0]!.seat_id}::uuid ORDER BY starts_on`)).toEqual([{ source: 'delegation', ended_on: null }, { source: 'delegation', ended_on: null }])
  })
})

describe('reads after a removal, an archived committee, the end without a reason', () => {
  it('the membership list of a body no longer shows a membership ended now', async () => {
    const m = await post(`/api/v1/bodies/${w.bodyA}/memberships`, 'ca', placement('p5', { participationKind: 'employee', voting: false, validFrom: await dayOffset(w.db.admin, -2) }))
    const list = async () => (await app.inject({ method: 'GET', url: `/api/v1/bodies/${w.bodyA}/memberships`, headers: edge(HOST, tok('plain')) })).json().memberships.map((x: { membershipId: string }) => x.membershipId)
    expect(await list()).toContain(m.json().id)
    expect((await post(`/api/v1/memberships/${m.json().id}/end`, 'ca', { now: true })).statusCode).toBe(200)
    expect(await list()).not.toContain(m.json().id)
    expect((await w.db.admin`SELECT end_reason FROM idt.membership WHERE membership_id = ${m.json().id}::uuid`)[0]!.end_reason).toBe('removed')
  })
  it('an archived committee takes nobody', async () => {
    const unit = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'committee', 'Zu')
    expect((await patch(`/api/v1/org-units/${unit}`, 'ca', { state: 'archived' })).statusCode).toBe(200)
    const r = await post(`/api/v1/bodies/${w.bodyA}/memberships`, 'ca', placement('p5', { orgUnitId: unit, participationKind: 'employee', voting: false }))
    expect(r.statusCode).toBe(400)
  })
  it('a planned end without a reason is a term end', async () => {
    const m = await post(`/api/v1/bodies/${w.bodyA}/memberships`, 'ca', placement('p3', { participationKind: 'employee', voting: false, validFrom: await dayOffset(w.db.admin, -2) }))
    expect((await post(`/api/v1/memberships/${m.json().id}/end`, 'ca', { endedOn: await dayOffset(w.db.admin, 3) })).statusCode).toBe(200)
    expect((await w.db.admin`SELECT end_reason FROM idt.membership WHERE membership_id = ${m.json().id}::uuid`)[0]!.end_reason).toBe('term_end')
  })
})

describe('memberships', () => {
  it('startMembership by a committee admin: the vote writes the ledger and returns changeId; a voting membership names a committee', async () => {
    const r = await post(`/api/v1/bodies/${w.bodyA}/memberships`, 'adm1', placement('p5'))
    expect(r.statusCode, r.body).toBe(201)
    expect(r.json().changeId).toMatch(/^[0-9a-f-]{36}$/)
    const rows = await changes(`membership_id = '${r.json().id}'::uuid`)
    expect(rows.map((c) => [c.kind, (c.after as { voting: boolean }).voting])).toEqual([['voting', true]])
    expect(await may(person('p5'), 'gov.vote.cast')).toBe(true)
    // a body-wide admin has the authority a placement without a committee asks for, and is told a vote needs a committee
    const noUnit = await post(`/api/v1/bodies/${w.bodyA}/memberships`, 'badm', placement('p6', { orgUnitId: null }))
    expect([noUnit.statusCode, type(noUnit)]).toEqual([422, 'unit-required'])
    const helper = await post(`/api/v1/bodies/${w.bodyA}/memberships`, 'ca', placement('p6', { participationKind: 'non_voting_helper', voting: true }))
    expect([helper.statusCode, type(helper)]).toEqual([422, 'voting-not-allowed'])
    const far = await post(`/api/v1/bodies/${w.bodyB}/memberships`, 'adm1', placement('p6', { orgUnitId: unitB }))
    expect([far.statusCode, type(far)]).toEqual([403, 'unit-scope'])
  })
  it('SELF-GRANT FENCE: an admin never places themselves with the vote or corrects their own membership; the one narrow case is a non-voting helper', async () => {
    const vote = await post(`/api/v1/bodies/${w.bodyA}/memberships`, 'ca', placement('ca'))
    expect([vote.statusCode, type(vote)]).toEqual([403, 'self-grant'])
    const member = await post(`/api/v1/bodies/${w.bodyA}/memberships`, 'ca', placement('ca', { participationKind: 'elected_member', voting: false }))
    expect([member.statusCode, type(member)]).toEqual([403, 'self-grant'])
    const helper = await post(`/api/v1/bodies/${w.bodyA}/memberships`, 'ca', placement('ca', { participationKind: 'non_voting_helper', voting: false }))
    expect(helper.statusCode, helper.body).toBe(201)
    const own = await patch(`/api/v1/memberships/${helper.json().id}`, 'ca', { voting: true, basis: { kind: 'decision' } })
    expect([own.statusCode, type(own)]).toEqual([403, 'self-grant'])
    // another admin does it, with the basis
    expect((await patch(`/api/v1/memberships/${helper.json().id}`, 'ca2', { voting: true, basis: { kind: 'decision' } })).statusCode).toBe(200)
    // ending one's own membership (resigning) is allowed
    expect((await post(`/api/v1/memberships/${helper.json().id}/end`, 'ca', { endReason: 'resigned', now: true })).statusCode).toBe(200)
  })
  it('correctMembership: the vote needs a basis, kind and flag change together, one ledger row; a voting-only change leaves the derived grant untouched, a date change re-derives it', async () => {
    const h = await post(`/api/v1/bodies/${w.bodyA}/memberships`, 'ca', placement('p6', { participationKind: 'non_voting_helper', voting: false }))
    const id = h.json().id as string
    const g0 = await originGrants(w.db.admin, { membershipId: id })
    expect(g0.map((g) => g.role_key)).toEqual(['helper'])
    const noBasis = await patch(`/api/v1/memberships/${id}`, 'ca', { voting: true })
    expect([noBasis.statusCode, type(noBasis)]).toEqual([422, 'basis-required'])
    const ref = uuidv7()
    const up = await patch(`/api/v1/memberships/${id}`, 'ca', { voting: true, basis: { kind: 'election', ref, note: 'Wahl vom Montag' } })
    expect(up.statusCode, up.body).toBe(200)
    expect(up.json().changeId).toBeTruthy()
    expect((await w.db.admin`SELECT participation_kind, voting FROM idt.membership WHERE membership_id = ${id}::uuid`)[0]).toEqual({ participation_kind: 'initiative_member', voting: true })
    expect((await changes(`membership_id = '${id}'::uuid`)).map((c) => [c.kind, c.basis_kind])).toEqual([['voting', 'election']])
    expect(await may(person('p6'), 'gov.vote.cast')).toBe(true)
    const g1 = (await originGrants(w.db.admin, { membershipId: id })).filter((g) => g.state === 'active')
    expect(g1.map((g) => g.role_key)).toEqual(['member'])
    // voting back to false is the reverse change; a voting-only change on a kind that keeps its kind writes no derived grant
    const e = await post(`/api/v1/bodies/${w.bodyA}/memberships`, 'ca', placement('p7'))
    const eid = e.json().id as string
    const ge = (await originGrants(w.db.admin, { membershipId: eid })).map((g) => g.grant_id)
    expect((await patch(`/api/v1/memberships/${eid}`, 'ca', { voting: false })).statusCode).toBe(200)
    expect((await originGrants(w.db.admin, { membershipId: eid })).map((g) => g.grant_id)).toEqual(ge)
    expect((await patch(`/api/v1/memberships/${eid}`, 'ca', { validUntil: await dayOffset(w.db.admin, 40) })).statusCode).toBe(200)
    expect((await originGrants(w.db.admin, { membershipId: eid })).length).toBe(ge.length + 1)
    expect((await patch(`/api/v1/memberships/${eid}`, 'ca', { voting: false })).statusCode).toBe(400)
    const back = await patch(`/api/v1/memberships/${id}`, 'ca', { voting: false })
    expect(back.statusCode).toBe(200)
    expect((await w.db.admin`SELECT participation_kind FROM idt.membership WHERE membership_id = ${id}::uuid`)[0]!.participation_kind).toBe('non_voting_helper')
  })
  it('correctMembership: dates that make an ended voting membership live again need a basis and write the ledger row; other date corrections ask for none', async () => {
    const unit = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'committee', 'Rueckkehr')
    const made = await post(`/api/v1/bodies/${w.bodyA}/memberships`, 'ca', placement('p5', { orgUnitId: unit, validUntil: await dayOffset(w.db.admin, -1) }))
    expect(made.statusCode, made.body).toBe(201)
    const id = made.json().id as string
    const url = `/api/v1/memberships/${id}`
    const rows = () => changes(`membership_id = '${id}'::uuid`)
    // over before and after: no basis, no further row
    expect((await patch(url, 'ca', { validUntil: await dayOffset(w.db.admin, -2) })).statusCode).toBe(200)
    const refused = await patch(url, 'ca', { validUntil: await dayOffset(w.db.admin, 30) })
    expect([refused.statusCode, type(refused)]).toEqual([422, 'basis-required'])
    expect((await rows()).length).toBe(1)
    const again = await patch(url, 'ca', { validUntil: await dayOffset(w.db.admin, 30), basis: { kind: 'decision' } })
    expect(again.statusCode, again.body).toBe(200)
    expect(again.json().changeId).toBeTruthy()
    const last = (await rows()).at(-1)!
    expect([last.kind, last.basis_kind, last.before, last.after]).toEqual(['voting', 'decision', { voting: false, participation_kind: 'elected_member' }, { voting: true, participation_kind: 'elected_member' }])
    // live already: a longer term asks for none
    expect((await patch(url, 'ca', { validUntil: await dayOffset(w.db.admin, 60) })).statusCode).toBe(200)
    expect((await rows()).length).toBe(2)
    // a window that starts tomorrow runs the ended term again too: the basis is named then, and bringing its start to today asks for none
    const second = await post(`/api/v1/bodies/${w.bodyA}/memberships`, 'ca', placement('p6', { orgUnitId: unit, validUntil: await dayOffset(w.db.admin, -1) }))
    expect(second.statusCode, second.body).toBe(201)
    const laterUrl = `/api/v1/memberships/${second.json().id}`
    const laterRows = () => changes(`membership_id = '${second.json().id}'::uuid`)
    const later = { validFrom: await dayOffset(w.db.admin, 1), validUntil: await dayOffset(w.db.admin, 30) }
    const unnamed = await patch(laterUrl, 'ca', later)
    expect([unnamed.statusCode, type(unnamed)]).toEqual([422, 'basis-required'])
    const named = await patch(laterUrl, 'ca', { ...later, basis: { kind: 'decision' } })
    expect(named.statusCode, named.body).toBe(200)
    expect(named.json().changeId).toBeTruthy()
    expect((await patch(laterUrl, 'ca', { validFrom: await dayOffset(w.db.admin, 0) })).statusCode).toBe(200)
    expect((await laterRows()).length).toBe(2)
  })
  it('END NOW: dead on the very next decision (date today AND the instant); a planned end today stays live to midnight', async () => {
    const a = await post(`/api/v1/bodies/${w.bodyA}/memberships`, 'ca', placement('plain'))
    const now = await post(`/api/v1/memberships/${a.json().id}/end`, 'ca', { endReason: 'removed', now: true })
    expect(now.statusCode, now.body).toBe(200)
    const row = (await w.db.admin`SELECT valid_until::text AS vu, ended_at IS NOT NULL AS stamped, end_reason, idt.is_live(valid_from, valid_until, ended_at) AS live FROM idt.membership WHERE membership_id = ${a.json().id}::uuid`)[0]!
    expect(row).toEqual({ vu: await dayOffset(w.db.admin, 0), stamped: true, end_reason: 'removed', live: false })
    expect(await may(person('plain'), 'gov.vote.cast')).toBe(false)
    expect(await may(person('plain'), 'idt.members.view')).toBe(false)
    expect((await originGrants(w.db.admin, { membershipId: a.json().id })).map((g) => g.state)).toEqual(['revoked'])
    expect((await changes(`membership_id = '${a.json().id}'::uuid`)).map((c) => c.kind)).toEqual(['voting', 'voting'])
    // a planned end on today's date: ended_at stays NULL, the right lasts until the end of the day
    const b = await post(`/api/v1/bodies/${w.bodyA}/memberships`, 'ca', placement('p1', { validFrom: '2021-01-01' }))
    const planned = await post(`/api/v1/memberships/${b.json().id}/end`, 'ca', { endReason: 'term_end', endedOn: await dayOffset(w.db.admin, 0) })
    expect(planned.statusCode, planned.body).toBe(200)
    expect((await w.db.admin`SELECT ended_at IS NULL AS open, idt.is_live(valid_from, valid_until, ended_at) AS live FROM idt.membership WHERE membership_id = ${b.json().id}::uuid`)[0]).toEqual({ open: true, live: true })
    expect(await may(person('p1'), 'gov.vote.cast')).toBe(true)
    const [g] = (await originGrants(w.db.admin, { membershipId: b.json().id })).filter((x) => x.state === 'active')
    expect(new Date(g!.valid_until!).getTime()).toBeGreaterThan(Date.now())
    // both a date and now, or neither, is a bad request
    expect((await post(`/api/v1/memberships/${b.json().id}/end`, 'ca', { endReason: 'term_end' })).statusCode).toBe(400)
    expect((await post(`/api/v1/memberships/${b.json().id}/end`, 'ca', { endReason: 'term_end', now: true, endedOn: await dayOffset(w.db.admin, 0) })).statusCode).toBe(400)
  })
  it('a membership ended now and started again the same day: the earlier one moves to the day before; started and ended today, the restart is refused', async () => {
    const early = await post(`/api/v1/bodies/${w.bodyA}/memberships`, 'ca', placement('p1', { participationKind: 'employee', voting: false, validFrom: await dayOffset(w.db.admin, -5) }))
    expect((await post(`/api/v1/memberships/${early.json().id}/end`, 'ca', { endReason: 'removed', now: true })).statusCode).toBe(200)
    const today = await dayOffset(w.db.admin, 0)
    const again = await post(`/api/v1/bodies/${w.bodyA}/memberships`, 'ca', placement('p1', { participationKind: 'employee', voting: false, validFrom: today }))
    expect(again.statusCode, again.body).toBe(201)
    expect((await w.db.admin`SELECT valid_until::text AS vu FROM idt.membership WHERE membership_id = ${early.json().id}::uuid`)[0]!.vu).toBe(await dayOffset(w.db.admin, -1))
    expect((await changes(`membership_id = '${early.json().id}'::uuid`)).map((c) => [c.kind, c.basis_note])).toContainEqual(['term_shift', 'succession_day_shift'])
    expect(await may(person('p1'), 'idt.members.view')).toBe(true)
    const same = await post(`/api/v1/bodies/${w.bodyA}/memberships`, 'ca', placement('p2', { participationKind: 'employee', voting: false, validFrom: today }))
    expect((await post(`/api/v1/memberships/${same.json().id}/end`, 'ca', { endReason: 'removed', now: true })).statusCode).toBe(200)
    const restart = await post(`/api/v1/bodies/${w.bodyA}/memberships`, 'ca', placement('p2', { participationKind: 'employee', voting: false, validFrom: today }))
    expect([restart.statusCode, type(restart)]).toEqual([409, 'same-day-restart'])
  })
})

describe('a planned end that is still ahead', () => {
  it('can be ended now (a removal takes effect at once), but is not re-ended by a date: that is a correction (membership and tenure alike)', async () => {
    const later = await dayOffset(w.db.admin, 20)
    const soon = await dayOffset(w.db.admin, 10)
    const m = await post(`/api/v1/bodies/${w.bodyA}/memberships`, 'ca', placement('p2', { participationKind: 'initiative_lead', voting: false, validFrom: await dayOffset(w.db.admin, -5) }))
    expect((await post(`/api/v1/memberships/${m.json().id}/end`, 'ca', { endReason: 'term_end', endedOn: soon })).statusCode).toBe(200)
    expect((await post(`/api/v1/memberships/${m.json().id}/end`, 'ca', { endReason: 'term_end', endedOn: later })).statusCode).toBe(400)
    expect((await post(`/api/v1/memberships/${m.json().id}/end`, 'ca', { endReason: 'removed', now: true })).statusCode).toBe(200)
    expect((await w.db.admin`SELECT end_reason, ended_at IS NOT NULL AS stamped FROM idt.membership WHERE membership_id = ${m.json().id}::uuid`)[0]).toEqual({ end_reason: 'removed', stamped: true })
    expect((await post(`/api/v1/memberships/${m.json().id}/end`, 'ca', { endReason: 'removed', now: true })).statusCode).toBe(400)

    const s = await post(`/api/v1/bodies/${w.bodyA}/seats`, 'ca', seatBody({ title: 'Befristet' }))
    const t = await post(`/api/v1/seats/${s.json().id}/tenures`, 'ca', { personId: person('p3'), startsOn: await dayOffset(w.db.admin, -5), source: 'appointment' })
    expect((await post(`/api/v1/tenures/${t.json().id}/end`, 'ca', { endReason: 'term_end', endedOn: soon })).statusCode).toBe(200)
    expect((await post(`/api/v1/tenures/${t.json().id}/end`, 'ca', { endReason: 'term_end', endedOn: later })).statusCode).toBe(400)
    expect((await post(`/api/v1/tenures/${t.json().id}/end`, 'ca', { endReason: 'removed', now: true })).statusCode).toBe(200)
    expect((await originGrants(w.db.admin, { tenureId: t.json().id })).filter((g) => g.state === 'active' || g.state === 'scheduled')).toHaveLength(0)
    expect((await post(`/api/v1/tenures/${t.json().id}/end`, 'ca', { endReason: 'removed', now: true })).statusCode).toBe(400)
  })
})

describe('archiving after a removal', () => {
  it('a committee whose members were all ended now can be archived at once (a row dated today is no open row)', async () => {
    const unit = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'committee', 'Leer')
    const m = await insertMembership(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: unit, personId: person('p4'), validFrom: await dayOffset(w.db.admin, -3) })
    const svc = createBodiesService({ authorizer: operatorAuthorizer })
    const ctx = { sql: w.db.app, customerId: w.db.customerId, actor: { kind: 'operator' as const, id: uuidv7() } }
    await expect(svc.archiveOrgUnit(ctx, unit)).rejects.toMatchObject({ code: 'CONFLICT' })
    expect((await post(`/api/v1/memberships/${m}/end`, 'ca', { endReason: 'removed', now: true })).statusCode).toBe(200)
    expect((await svc.archiveOrgUnit(ctx, unit)).orgUnitId).toBe(unit)
  })
})

describe('tenures', () => {
  let seat: string
  const startOn = (who: string, personName: string, seatId: string, o: Record<string, unknown> = {}) =>
    post(`/api/v1/seats/${seatId}/tenures`, who, { personId: person(personName), startsOn: '2020-01-01', source: 'appointment', ...o })
  it('startTenure: the office grant is derived; an admin never takes an office for themselves; another admin does; the ledger holds one row', async () => {
    const s = await post(`/api/v1/bodies/${w.bodyA}/seats`, 'ca', seatBody({ title: 'Vorsitz' }))
    seat = s.json().id
    const own = await startOn('ca', 'ca', seat)
    expect([own.statusCode, type(own)]).toEqual([403, 'self-grant'])
    const done = await startOn('it', 'ca', seat)
    expect(done.statusCode, done.body).toBe(201)
    expect(done.json().changeId).toBeTruthy()
    expect((await originGrants(w.db.admin, { tenureId: done.json().id })).map((g) => g.source)).toEqual(['seat_tenure'])
    expect((await changes(`tenure_id = '${done.json().id}'::uuid`)).map((c) => c.kind)).toEqual(['office_assign'])
    // ending one's own tenure (resigning) is allowed
    expect((await post(`/api/v1/tenures/${done.json().id}/end`, 'ca', { endReason: 'resigned', now: true })).statusCode).toBe(200)
  })
  it('a single-holder seat hands over: the old tenure ends the day before and the derived grants swap', async () => {
    const s = await post(`/api/v1/bodies/${w.bodyA}/seats`, 'ca', seatBody({ title: 'Wechsel' }))
    const a = await startOn('ca', 'p1', s.json().id, { startsOn: await dayOffset(w.db.admin, -10) })
    const today = await dayOffset(w.db.admin, 0)
    const b = await startOn('ca', 'p2', s.json().id, { startsOn: today })
    expect(b.statusCode, b.body).toBe(201)
    expect((await w.db.admin`SELECT ended_on::text AS e, end_reason FROM idt.tenure WHERE tenure_id = ${a.json().id}::uuid`)[0]).toEqual({ e: await dayOffset(w.db.admin, -1), end_reason: 'succeeded' })
    expect((await originGrants(w.db.admin, { tenureId: a.json().id })).every((g) => g.state !== 'active' && g.state !== 'scheduled')).toBe(true)
    expect((await originGrants(w.db.admin, { tenureId: b.json().id })).map((g) => g.state)).toEqual(['active'])
    expect((await changes(`tenure_id = '${a.json().id}'::uuid`)).map((c) => c.kind)).toEqual(['office_assign', 'office_end'])
  })
  it('END NOW then a new holder the same day: the earlier moves to the day before and stays dead; started and ended today, the restart is refused (409)', async () => {
    const s = await post(`/api/v1/bodies/${w.bodyA}/seats`, 'ca', seatBody({ title: 'Heute' }))
    const old = await startOn('ca', 'p3', s.json().id, { startsOn: await dayOffset(w.db.admin, -6) })
    const gone = await post(`/api/v1/tenures/${old.json().id}/end`, 'ca', { endReason: 'removed', now: true })
    expect(gone.statusCode, gone.body).toBe(200)
    expect((await w.db.admin`SELECT ended_on::text AS e, ended_at IS NOT NULL AS stamped FROM idt.tenure WHERE tenure_id = ${old.json().id}::uuid`)[0]).toEqual({ e: await dayOffset(w.db.admin, 0), stamped: true })
    expect((await originGrants(w.db.admin, { tenureId: old.json().id })).filter((g) => g.state === 'active')).toHaveLength(0)
    const today = await dayOffset(w.db.admin, 0)
    const fresh = await startOn('ca', 'p4', s.json().id, { startsOn: today })
    expect(fresh.statusCode, fresh.body).toBe(201)
    expect((await w.db.admin`SELECT ended_on::text AS e FROM idt.tenure WHERE tenure_id = ${old.json().id}::uuid`)[0]!.e).toBe(await dayOffset(w.db.admin, -1))
    expect((await changes(`tenure_id = '${old.json().id}'::uuid`)).map((c) => [c.kind, c.basis_note])).toContainEqual(['term_shift', 'succession_day_shift'])
    // started today and ended today, then a restart today
    const s2 = await post(`/api/v1/bodies/${w.bodyA}/seats`, 'ca', seatBody({ title: 'Heute 2' }))
    const t = await startOn('ca', 'p5', s2.json().id, { startsOn: today })
    expect((await post(`/api/v1/tenures/${t.json().id}/end`, 'ca', { endReason: 'removed', now: true })).statusCode).toBe(200)
    const restart = await startOn('ca', 'p6', s2.json().id, { startsOn: today })
    expect([restart.statusCode, type(restart)]).toEqual([409, 'same-day-restart'])
  })
  it('a planned end is live to the end of that day; a role retired since does not stop ending the office', async () => {
    const s = await post(`/api/v1/bodies/${w.bodyA}/seats`, 'ca', seatBody({ title: 'Geplant' }))
    const t = await startOn('ca', 'p7', s.json().id, { startsOn: await dayOffset(w.db.admin, -3) })
    const planned = await post(`/api/v1/tenures/${t.json().id}/end`, 'ca', { endReason: 'term_end', endedOn: await dayOffset(w.db.admin, 0) })
    expect(planned.statusCode, planned.body).toBe(200)
    expect((await w.db.admin`SELECT ended_at IS NULL AS open, idt.is_live(starts_on, ended_on, ended_at) AS live FROM idt.tenure WHERE tenure_id = ${t.json().id}::uuid`)[0]).toEqual({ open: true, live: true })
    // a role retired since the office was taken up: ending the office (and a membership of a group) must still work
    const s2 = await post(`/api/v1/bodies/${w.bodyA}/seats`, 'ca', seatBody({ title: 'Verwaist' }))
    const t2 = await startOn('ca', 'plain', s2.json().id, { startsOn: await dayOffset(w.db.admin, -3) })
    await w.db.admin`UPDATE idt.role SET state = 'retired' WHERE role_key = ${s2.json().conferredRoleKey}`
    const ended = await post(`/api/v1/tenures/${t2.json().id}/end`, 'ca', { endReason: 'term_end', now: true })
    expect(ended.statusCode, ended.body).toBe(200)
    expect((await originGrants(w.db.admin, { tenureId: t2.json().id })).filter((g) => g.state === 'active' || g.state === 'scheduled')).toHaveLength(0)
  })
  it('endTenuresBulk is atomic: one unknown id ends none, all valid ends 30 with one ledger row each', async () => {
    const s = await w.db.admin<{ seat_id: string }[]>`
      INSERT INTO idt.seat (customer_id, body_id, org_unit_id, title, seat_kind, fill_mode, holder_cardinality, voting, created_by_kind, updated_by_kind)
      VALUES (${w.db.customerId}::uuid, ${w.bodyA}::uuid, ${unitA}::uuid, 'Beisitz', 'voting_member', 'appointment', 'multiple', false, 'system', 'system') RETURNING seat_id::text`
    const ids: string[] = []
    for (let i = 0; i < 30; i++) {
      const pid = uuidv7()
      await insertPerson(w.db.admin, w.db.customerId, pid, `sub-bulk-${i}`)
      const t = await w.db.admin<{ tenure_id: string }[]>`
        INSERT INTO idt.tenure (customer_id, body_id, seat_id, seat_holder_cardinality, person_id, starts_on, source, created_by_kind, updated_by_kind)
        VALUES (${w.db.customerId}::uuid, ${w.bodyA}::uuid, ${s[0]!.seat_id}::uuid, 'multiple', ${pid}::uuid, ${await dayOffset(w.db.admin, -4)}::date, 'appointment', 'system', 'system') RETURNING tenure_id::text`
      ids.push(t[0]!.tenure_id)
    }
    const bad = await post('/api/v1/tenures/end-bulk', 'ca', { tenureIds: [...ids, uuidv7()], now: true, endReason: 'removed' })
    expect(bad.statusCode).toBe(404)
    expect(await count('idt.tenure WHERE ended_on IS NOT NULL AND seat_id = \'' + s[0]!.seat_id + '\'')).toBe(0)
    const stranger = await post('/api/v1/tenures/end-bulk', 'adm2', { tenureIds: ids, now: true, endReason: 'removed' })
    expect([stranger.statusCode, type(stranger)]).toEqual([403, 'unit-scope'])
    expect(await count('idt.tenure WHERE ended_on IS NOT NULL AND seat_id = \'' + s[0]!.seat_id + '\'')).toBe(0)
    const ok = await post('/api/v1/tenures/end-bulk', 'ca', { tenureIds: ids, now: true, endReason: 'removed' })
    expect(ok.statusCode, ok.body).toBe(200)
    expect(ok.json().tenures).toHaveLength(30)
    expect(await count('idt.tenure WHERE ended_at IS NOT NULL AND seat_id = \'' + s[0]!.seat_id + '\'')).toBe(30)
    expect((await changes(`kind = 'office_end' AND tenure_id = ANY ('{${ids.join(',')}}'::uuid[])`))).toHaveLength(30)
    expect((await post('/api/v1/tenures/end-bulk', 'ca', { tenureIds: [], now: true })).statusCode).toBe(400)
  })
})

describe('refusals of the database are problem types, never a 500', () => {
  it('a group whose member role is no longer valid answers unit_member_role_invalid (422) when a member is placed', async () => {
    const g2 = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'group', 'Kaputt')
    await w.db.admin`UPDATE idt.org_unit SET member_role_key = ${'ofc_0123456789ab'} WHERE org_unit_id = ${g2}::uuid`
    const r = await post(`/api/v1/bodies/${w.bodyA}/memberships`, 'ca', placement('p1', { orgUnitId: g2, participationKind: 'initiative_member', voting: false }))
    expect([r.statusCode, type(r)]).toEqual([422, 'unit-member-role-invalid'])
  })
  it('a fresh step-up is asked where the rights of a bundle are privileged (401 insufficient_user_authentication)', async () => {
    const s = await post(`/api/v1/bodies/${w.bodyA}/seats`, 'ca', seatBody({ title: 'Mitgliederverwaltung' }))
    const r = await call('PATCH', `/api/v1/seats/${s.json().id}`, 'ca', { capabilityKeys: ['idt.membership.manage'] })
    expect(r.statusCode).toBe(200)
    claims.set(tok('ca'), { sub: 'sub-ca', acr: 'loa2', auth_time: NOW() - 4000 })
    const stale = await patch(`/api/v1/seats/${s.json().id}`, 'ca', { capabilityKeys: [] })
    expect([stale.statusCode, type(stale)]).toEqual([401, 'insufficient-user-authentication'])
    claims.set(tok('ca'), { sub: 'sub-ca', acr: 'loa2', auth_time: NOW() - 20 })
    expect((await patch(`/api/v1/seats/${s.json().id}`, 'ca', { capabilityKeys: [] })).statusCode).toBe(200)
  })
})

describe('review round 1: moving or stretching the office you hold, binding a subject, withdrawing before the start', () => {
  const bundleOf = async (seatId: string) => (await w.db.admin`SELECT conferred_role_key FROM idt.seat WHERE seat_id = ${seatId}::uuid`)[0]!.conferred_role_key as string | null
  it('the holder of an office moves it to another committee only through someone else; the bundle keys staying the same changes nothing', async () => {
    const unit2 = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'committee', 'Ausschuss Eigen')
    const keys = ['gov.meeting.chair', 'gov.nonpublic.read']
    const s = await post(`/api/v1/bodies/${w.bodyA}/seats`, 'ca2', seatBody({ title: 'Eigener Umzug' }))
    const seatId = s.json().id as string
    expect((await patch(`/api/v1/seats/${seatId}`, 'ca2', { capabilityKeys: keys })).statusCode).toBe(200)
    expect((await post(`/api/v1/seats/${seatId}/tenures`, 'ca2', { personId: person('ca'), startsOn: await dayOffset(w.db.admin, -2), source: 'appointment' })).statusCode).toBe(201)
    expect(await may(person('ca'), 'gov.meeting.chair', unitA)).toBe(true)
    expect(await may(person('ca'), 'gov.meeting.chair', unit2)).toBe(false)
    const same = await post('/api/v1/roles', 'ca', { unitId: unit2, labelDe: 'Gleich', labelEn: 'Same', capabilityKeys: keys })
    expect(same.statusCode, same.body).toBe(201)
    const own = await patch(`/api/v1/seats/${seatId}`, 'ca', { orgUnitId: unit2, conferredRoleKey: same.json().roleKey })
    expect([own.statusCode, type(own)]).toEqual([403, 'self-grant'])
    expect(await may(person('ca'), 'gov.meeting.chair', unit2)).toBe(false)
    expect((await w.db.admin`SELECT org_unit_id::text AS u FROM idt.seat WHERE seat_id = ${seatId}::uuid`)[0]!.u).toBe(unitA)
    // the neighbouring case: another admin moves it
    const other = await patch(`/api/v1/seats/${seatId}`, 'ca2', { orgUnitId: unit2, conferredRoleKey: same.json().roleKey })
    expect(other.statusCode, other.body).toBe(200)
    expect(await may(person('ca'), 'gov.meeting.chair', unit2)).toBe(true)
  })
  it('a seat with no bundle is not moved by its own holder either', async () => {
    const unit2 = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'committee', 'Ausschuss Leer')
    const s = await post(`/api/v1/bodies/${w.bodyA}/seats`, 'ca2', seatBody({ title: 'Ohne Buendel' }))
    const seatId = s.json().id as string
    await w.db.admin`UPDATE idt.seat SET conferred_role_key = NULL WHERE seat_id = ${seatId}::uuid`
    expect(await bundleOf(seatId)).toBeNull()
    expect((await post(`/api/v1/seats/${seatId}/tenures`, 'ca2', { personId: person('ca'), startsOn: await dayOffset(w.db.admin, -2), source: 'appointment' })).statusCode).toBe(201)
    expect(await may(person('ca'), 'gov.office.hold', unit2)).toBe(false)
    const own = await patch(`/api/v1/seats/${seatId}`, 'ca', { orgUnitId: unit2 })
    expect([own.statusCode, type(own)]).toEqual([403, 'self-grant'])
    expect(await may(person('ca'), 'gov.office.hold', unit2)).toBe(false)
    expect((await patch(`/api/v1/seats/${seatId}`, 'ca2', { orgUnitId: unit2 })).statusCode).toBe(200)
  })
  it('the holder of an office does not raise its grace period (that would bring a lapsed right back); lowering it, or another admin raising it, is fine', async () => {
    const s = await post(`/api/v1/bodies/${w.bodyA}/seats`, 'ca2', seatBody({ title: 'Eigene Gnade', graceDays: 5 }))
    const seatId = s.json().id as string
    expect((await patch(`/api/v1/seats/${seatId}`, 'ca2', { capabilityKeys: ['gov.meeting.chair'] })).statusCode).toBe(200)
    expect((await post(`/api/v1/seats/${seatId}/tenures`, 'ca2', {
      personId: person('ca'), startsOn: await dayOffset(w.db.admin, -60), plannedEndOn: await dayOffset(w.db.admin, -20), source: 'appointment',
    })).statusCode).toBe(201)
    expect(await may(person('ca'), 'gov.meeting.chair')).toBe(false)
    const own = await patch(`/api/v1/seats/${seatId}`, 'ca', { graceDays: 90 })
    expect([own.statusCode, type(own)]).toEqual([403, 'self-grant'])
    expect(await may(person('ca'), 'gov.meeting.chair')).toBe(false)
    expect((await patch(`/api/v1/seats/${seatId}`, 'ca', { graceDays: 2 })).statusCode).toBe(200)
    expect((await patch(`/api/v1/seats/${seatId}`, 'ca2', { graceDays: 90 })).statusCode).toBe(200)
    expect(await may(person('ca'), 'gov.meeting.chair')).toBe(true)
  })
  it('an admin of one committee does not bind a subject to an invited person who holds something in another committee; their own committee, or nothing at all, is fine', async () => {
    const invite = async (n: number) =>
      (await w.db.admin<{ person_id: string }[]>`
        INSERT INTO idt.person (customer_id, display_name, email, pseudonym, created_by_kind, updated_by_kind)
        VALUES (${w.db.customerId}::uuid, ${`Bind ${n}`}, ${`bind${n}@example.test`}, ${`p_bind${n}`}, 'system', 'system') RETURNING person_id::text`)[0]!.person_id
    const ensure = (n: number) => post('/api/v1/persons/ensure', 'adm1', { idpSubject: `sub-bind-${n}`, displayName: `Bind ${n}`, email: `bind${n}@example.test`, orgUnitId: unitA })
    const row = async (id: string) => (await w.db.admin`SELECT idp_subject, account_state FROM idt.person WHERE person_id = ${id}::uuid`)[0]
    // an office in another committee
    const boss = await invite(1)
    const seatB = await post(`/api/v1/bodies/${w.bodyB}/seats`, 'ca', seatBody({ orgUnitId: unitB, title: 'Fremdes Amt', templateKey: 'finance' }))
    expect((await post(`/api/v1/seats/${seatB.json().id}/tenures`, 'ca', { personId: boss, startsOn: await dayOffset(w.db.admin, -1), source: 'appointment' })).statusCode).toBe(201)
    const taken = await ensure(1)
    expect([taken.statusCode, type(taken)]).toEqual([403, 'unit-scope'])
    expect(await row(boss)).toEqual({ idp_subject: null, account_state: 'invited' })
    // a membership of another committee
    const member = await invite(2)
    await insertMembership(w.db.admin, w.db.customerId, { bodyId: w.bodyB, orgUnitId: unitB, personId: member, validFrom: await dayOffset(w.db.admin, -3) })
    expect((await ensure(2)).statusCode).toBe(403)
    expect(await row(member)).toEqual({ idp_subject: null, account_state: 'invited' })
    // a direct grant that is not tied to this committee
    const granted = await invite(3)
    await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyB, personId: granted, key: 'body_admin', resource: { kind: 'org_unit', id: unitB } })
    expect((await ensure(3)).statusCode).toBe(403)
    // a grant with no resource at all (customer-wide or body-wide) is outside every committee
    const wide = await invite(6)
    await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.verwaltung, personId: wide, key: 'council_admin' })
    expect((await ensure(6)).statusCode).toBe(403)
    expect(await row(wide)).toEqual({ idp_subject: null, account_state: 'invited' })
    // the neighbouring cases that must pass: nothing held, and a membership of this very committee
    const nothing = await invite(4)
    expect((await ensure(4)).statusCode).toBe(200)
    expect((await row(nothing))!.account_state).toBe('active')
    const here = await invite(5)
    await insertMembership(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: unitA, personId: here, validFrom: await dayOffset(w.db.admin, -3) })
    expect((await ensure(5)).statusCode).toBe(200)
    expect((await row(here))!.idp_subject).toBe('sub-bind-5')
    // the customer-wide administrator binds as before
    expect((await post('/api/v1/persons/ensure', 'ca', { idpSubject: 'sub-bind-1', displayName: 'Bind 1', email: 'bind1@example.test' })).statusCode).toBe(200)
    expect((await row(boss))!.idp_subject).toBe('sub-bind-1')
  })
  it('moving an occupied seat with a privileged bundle asks the fresh step-up even when the keys stay the same', async () => {
    const unit2 = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'committee', 'Ausschuss Stufe')
    const keys = ['idt.membership.manage', 'gov.nonpublic.read']
    const s = await post(`/api/v1/bodies/${w.bodyA}/seats`, 'ca', seatBody({ title: 'Stufe' }))
    const seatId = s.json().id as string
    expect((await patch(`/api/v1/seats/${seatId}`, 'ca', { capabilityKeys: keys })).statusCode).toBe(200)
    expect((await post(`/api/v1/seats/${seatId}/tenures`, 'ca', { personId: person('p2'), startsOn: await dayOffset(w.db.admin, -2), source: 'appointment' })).statusCode).toBe(201)
    const same = await post('/api/v1/roles', 'ca', { unitId: unit2, labelDe: 'Stufe', labelEn: 'Step', capabilityKeys: keys })
    claims.set(tok('ca'), { sub: 'sub-ca', acr: 'loa2', auth_time: NOW() - 4000 })
    const stale = await patch(`/api/v1/seats/${seatId}`, 'ca', { orgUnitId: unit2, conferredRoleKey: same.json().roleKey })
    claims.set(tok('ca'), { sub: 'sub-ca', acr: 'loa2', auth_time: NOW() - 20 })
    expect([stale.statusCode, type(stale)]).toEqual([401, 'insufficient-user-authentication'])
    expect((await w.db.admin`SELECT org_unit_id::text AS u FROM idt.seat WHERE seat_id = ${seatId}::uuid`)[0]!.u).toBe(unitA)
    expect((await patch(`/api/v1/seats/${seatId}`, 'ca', { orgUnitId: unit2, conferredRoleKey: same.json().roleKey })).statusCode).toBe(200)
  })
  it('a withdrawn row is parked on a day that no other holder of the seat has, and an interim holder from today still starts', async () => {
    const unit4 = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'committee', 'Ausschuss Park')
    const ahead = await dayOffset(w.db.admin, 20)
    const s = (await post(`/api/v1/bodies/${w.bodyA}/seats`, 'ca', seatBody({ orgUnitId: unit4, title: 'Park' }))).json().id as string
    // the previous holder ended yesterday: the parked day must not be theirs
    const prev = await post(`/api/v1/seats/${s}/tenures`, 'ca', { personId: person('p6'), startsOn: await dayOffset(w.db.admin, -10), source: 'election' })
    expect((await post(`/api/v1/tenures/${prev.json().id}/end`, 'ca', { endReason: 'term_end', endedOn: await dayOffset(w.db.admin, -1) })).statusCode).toBe(200)
    const ghost = await post(`/api/v1/seats/${s}/tenures`, 'ca', { personId: person('p7'), startsOn: ahead, source: 'election' })
    expect(ghost.statusCode, ghost.body).toBe(201)
    expect((await post(`/api/v1/tenures/${ghost.json().id}/end`, 'ca', { endReason: 'resigned', now: true })).statusCode).toBe(200)
    const day = (await w.db.admin`SELECT starts_on::text AS d FROM idt.tenure WHERE tenure_id = ${ghost.json().id}::uuid`)[0]!.d as string
    expect(day < (await dayOffset(w.db.admin, -1))).toBe(true)
    // the previous holder's record is untouched
    expect((await w.db.admin`SELECT ended_on::text AS e FROM idt.tenure WHERE tenure_id = ${prev.json().id}::uuid`)[0]!.e).toBe(await dayOffset(w.db.admin, -1))
    // an interim holder from today works
    expect((await post(`/api/v1/seats/${s}/tenures`, 'ca', { personId: person('p5'), startsOn: await dayOffset(w.db.admin, 0), source: 'appointment' })).statusCode).toBe(201)
  })
  it('withdrawing a tenure or a membership that has not started frees its dates: the same start date, and an interim holder from today, both work', async () => {
    const unit3 = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'committee', 'Ausschuss Rueckzug')
    const ahead = await dayOffset(w.db.admin, 16)
    const today = await dayOffset(w.db.admin, 0)
    const dead = (id: string) => w.db.admin`SELECT starts_on::text AS s, ended_on::text AS e, ended_at IS NOT NULL AS stamped FROM idt.tenure WHERE tenure_id = ${id}::uuid`
    const tenureCase = async (title: string) => (await post(`/api/v1/bodies/${w.bodyA}/seats`, 'ca', seatBody({ orgUnitId: unit3, title }))).json().id as string
    const seatA = await tenureCase('Rueckzug A')
    const first = await post(`/api/v1/seats/${seatA}/tenures`, 'ca', { personId: person('p1'), startsOn: ahead, source: 'election' })
    expect(first.statusCode, first.body).toBe(201)
    expect((await post(`/api/v1/tenures/${first.json().id}/end`, 'ca', { endReason: 'resigned', now: true })).statusCode).toBe(200)
    const gone = (await dead(first.json().id))[0]!
    expect(gone.stamped).toBe(true)
    expect(gone.e! <= today && gone.s === gone.e).toBe(true)
    const same = await post(`/api/v1/seats/${seatA}/tenures`, 'ca', { personId: person('p2'), startsOn: ahead, source: 'election' })
    expect(same.statusCode, same.body).toBe(201)
    const seatB = await tenureCase('Rueckzug B')
    const second = await post(`/api/v1/seats/${seatB}/tenures`, 'ca', { personId: person('p1'), startsOn: ahead, source: 'election' })
    expect((await post(`/api/v1/tenures/${second.json().id}/end`, 'ca', { endReason: 'resigned', now: true })).statusCode).toBe(200)
    const interim = await post(`/api/v1/seats/${seatB}/tenures`, 'ca', { personId: person('p3'), startsOn: today, source: 'appointment' })
    expect(interim.statusCode, interim.body).toBe(201)
    expect(await may(person('p3'), 'gov.office.hold', unit3)).toBe(true)

    const place = (who: string, from: string) => post(`/api/v1/bodies/${w.bodyA}/memberships`, 'ca', placement(who, { orgUnitId: unit3, validFrom: from }))
    const m1 = await place('p4', ahead)
    expect(m1.statusCode, m1.body).toBe(201)
    expect((await post(`/api/v1/memberships/${m1.json().id}/end`, 'ca', { endReason: 'removed', now: true })).statusCode).toBe(200)
    expect((await place('p4', ahead)).statusCode).toBe(201)
    const m2 = await place('p5', ahead)
    expect((await post(`/api/v1/memberships/${m2.json().id}/end`, 'ca', { endReason: 'removed', now: true })).statusCode).toBe(200)
    expect((await place('p5', today)).statusCode).toBe(201)
    expect(await may(person('p5'), 'gov.vote.cast', unit3)).toBe(true)
  })
  it('a withdrawn row is no held vote or office in any dated read, and never blocks a backdated start (tenure and membership)', async () => {
    const unit5 = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'committee', 'Ausschuss Spur')
    const yesterday = await dayOffset(w.db.admin, -1)
    const back = await dayOffset(w.db.admin, -7)
    const ahead = await dayOffset(w.db.admin, 24)
    const later = await dayOffset(w.db.admin, 5)
    const read = (url: string) => app.inject({ method: 'GET', url, headers: edge(HOST, tok('ca')) })
    const newSeat = async (title: string) => (await post(`/api/v1/bodies/${w.bodyA}/seats`, 'ca', seatBody({ orgUnitId: unit5, title }))).json().id as string
    const ids = (r: { json(): Record<string, { tenureId?: string; membershipId?: string }[]> }, key: string) => r.json()[key]!.map((x) => x.tenureId ?? x.membershipId)

    // a tenure entered with a wrong future date and withdrawn: not an office held yesterday, in no list of the seat
    const seat = await newSeat('Spur A')
    const wrong = await post(`/api/v1/seats/${seat}/tenures`, 'ca', { personId: person('p1'), startsOn: ahead, source: 'election' })
    expect(wrong.statusCode, wrong.body).toBe(201)
    expect((await post(`/api/v1/tenures/${wrong.json().id}/end`, 'ca', { endReason: 'resigned', now: true })).statusCode).toBe(200)
    expect(ids(await read(`/api/v1/seats/${seat}/tenures`), 'tenures')).not.toContain(wrong.json().id)
    // ... and the true start in the past is entered afterwards: a start a week ago, with and without a planned end, and yesterday
    const cases: [string, string, Record<string, unknown>][] = [['Spur B', back, {}], ['Spur C', back, { plannedEndOn: later }], ['Spur D', yesterday, {}]]
    for (const [title, startsOn, extra] of cases) {
      const s = await newSeat(title)
      const gone = await post(`/api/v1/seats/${s}/tenures`, 'ca', { personId: person('p2'), startsOn: ahead, source: 'election' })
      expect((await post(`/api/v1/tenures/${gone.json().id}/end`, 'ca', { endReason: 'resigned', now: true })).statusCode).toBe(200)
      const real = await post(`/api/v1/seats/${s}/tenures`, 'ca', { personId: person('p3'), startsOn, source: 'election', ...extra })
      expect([title, real.statusCode, real.body.slice(0, 120)]).toEqual([title, 201, real.body.slice(0, 120)])
      expect(ids(await read(`/api/v1/seats/${s}/tenures`), 'tenures')).toEqual([real.json().id])
    }

    // a membership placed with the vote and withdrawn before it started: no member yesterday, today or on its planned day
    const place = (who: string, o: Record<string, unknown>) => post(`/api/v1/bodies/${w.bodyA}/memberships`, 'ca', placement(who, { orgUnitId: unit5, ...o }))
    const m = await place('p4', { validFrom: ahead })
    expect(m.statusCode, m.body).toBe(201)
    expect((await post(`/api/v1/memberships/${m.json().id}/end`, 'ca', { endReason: 'removed', now: true })).statusCode).toBe(200)
    for (const day of [yesterday, await dayOffset(w.db.admin, 0), ahead, back]) {
      const r = await read(`/api/v1/bodies/${w.bodyA}/memberships?asOf=${day}`)
      expect([day, ids(r, 'memberships').includes(m.json().id)]).toEqual([day, false])
    }
    // the true placement, backdated, is entered afterwards (planned end and open ended)
    const dated = await place('p4', { validFrom: back, validUntil: later })
    expect(dated.statusCode, dated.body).toBe(201)
    const open = await place('p5', { validFrom: yesterday })
    expect(open.statusCode, open.body).toBe(201)
    expect(ids(await read(`/api/v1/bodies/${w.bodyA}/memberships?asOf=${yesterday}`), 'memberships')).toEqual(expect.arrayContaining([dated.json().id, open.json().id]))
    expect(ids(await read(`/api/v1/bodies/${w.bodyA}/memberships?asOf=${yesterday}`), 'memberships')).not.toContain(m.json().id)
  })
})

describe('events', () => {
  it('the roster writes enqueue the identity events that exist; the derived grants write no grant event, and a seat update writes none', async () => {
    const types = (await w.db.admin<{ event_type: string }[]>`SELECT DISTINCT event_type FROM idt.outbox`).map((r) => r.event_type)
    for (const t of ['person.invited', 'person.activated', 'orgunit.created', 'orgunit.archived', 'seat.created', 'membership.started', 'membership.corrected', 'membership.ended', 'tenure.started', 'tenure.ended']) {
      expect(types, t).toContain(`de.gremion.idt.${t}.v1`)
    }
    expect(types.filter((t) => t.includes('.grant.'))).toEqual([])
    const before = await count('idt.outbox')
    const s = await post(`/api/v1/bodies/${w.bodyA}/seats`, 'ca', seatBody({ title: 'Ohne Ereignis' }))
    const afterCreate = await count('idt.outbox')
    expect(afterCreate).toBe(before + 1)
    expect((await patch(`/api/v1/seats/${s.json().id}`, 'ca', { title: 'Mit Ereignis?' })).statusCode).toBe(200)
    expect(await count('idt.outbox')).toBe(afterCreate)
  })
})
