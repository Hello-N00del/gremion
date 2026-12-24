// The five authz operations through the real Fastify app (spec-first template,
// response contract on) over a real PG18 kernel database: the tenancy hook is
// the in-memory fake of test/harness, the database and RLS are real.
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../../src/app/build.ts'
import { APEX, edge, fakeDeps, tenantRow, world } from '../harness/fakes.ts'
import { buildWorld as buildAuthzWorld, dayOffset, insertMembership, insertOrgUnit, originGrants, seedGrant, type World } from './world.ts'

const HOST = `t.${APEX}`
const NOW = () => Math.floor(Date.now() / 1000)
const SECRET = 'publishing-module-secret-0123456789'
let w: World
let app: FastifyInstance
let fw: ReturnType<typeof world>
let rec: ReturnType<typeof fakeDeps>['rec']
const claimsOf = new Map<string, Record<string, unknown>>()

beforeAll(async () => {
  w = await buildAuthzWorld('http', undefined, ['admin', 'alice', 'bob', 'ca', 'zed', 'yan', 'mia', 'noa'])
  await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyA, personId: w.persons.admin!, key: 'body_admin' })
  fw = world()
  fw.tenants.set(w.db.customerId, tenantRow(w.db.customerId, 'http'))
  fw.domains.set(HOST, w.db.customerId)
  fw.enabled.set(w.db.customerId, ['publishing', 'votes', 'board', 'calendar', 'finance'].map((moduleKey) => ({ moduleKey, semver: '1.0.0' })))
  fw.moduleSecrets.set('publishing', SECRET)
  await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.verwaltung, personId: w.persons.ca!, key: 'council_admin' })
  claimsOf.set('tok-ghost', { sub: 'sub-nobody', acr: 'loa2', auth_time: NOW() - 20 })
  claimsOf.set('tok-ca', { sub: 'sub-ca', acr: 'loa2', auth_time: NOW() - 20 })
  claimsOf.set('tok-fresh', { sub: 'sub-admin', acr: 'loa2', auth_time: NOW() - 20 })
  claimsOf.set('tok-stale', { sub: 'sub-admin', acr: 'loa2', auth_time: NOW() - 4000 })
  const faked = fakeDeps(fw, {
    tokens: { verify: async (token) => claimsOf.get(token) ?? Promise.reject(new Error('bad token')) },
    kernelDb: async () => w.db.app,
  })
  rec = faked.rec
  app = buildApp({}, faked.deps)
})
afterAll(async () => {
  await app?.close()
  await w?.db.close()
})

const bearer = (tok: string) => edge(HOST, tok, { 'content-type': 'application/json' })
const post = (url: string, tok: string, payload?: unknown) =>
  app.inject({ method: 'POST', url, headers: payload === undefined ? edge(HOST, tok) : bearer(tok), payload: payload as never })
const issue = (o: Record<string, unknown> = {}) => ({ bodyId: w.bodyA, subjectPersonId: w.persons.alice!, grantKind: 'role', key: 'chair', granterRole: 'body_admin', ...o })

describe('authz over HTTP', () => {
  it('decideAuthz (module caller): allow with a granted capability, deny with its reason, a positive 200 either way', async () => {
    const headers = { host: 'kernel-api:3000', 'x-gremion-module': 'publishing', 'x-internal-auth': SECRET, 'x-tenant-id': w.db.customerId, 'content-type': 'application/json' }
    const allow = await app.inject({ method: 'POST', url: '/api/v1/authz/decisions', headers, payload: { subject: 'sub-admin', bodyId: w.bodyA, capability: 'idt.grant.manage' } })
    expect(allow.statusCode).toBe(200)
    expect(allow.json()).toMatchObject({ allow: true, reason: 'granted' })
    const deny = await app.inject({ method: 'POST', url: '/api/v1/authz/decisions', headers, payload: { subject: 'sub-admin', bodyId: w.bodyB, capability: 'idt.grant.manage' } })
    expect(deny.statusCode).toBe(200)
    expect(deny.json()).toEqual({ allow: false, reason: 'no_grant', grantIds: [] })
  })
  it('a bearer person is not a module caller for decideAuthz (no secret -> refused)', async () => {
    const r = await post('/api/v1/authz/decisions', 'tok-fresh', { subject: 'sub-admin', bodyId: w.bodyA, capability: 'idt.grant.manage' })
    expect(r.statusCode).toBe(403)
    expect(r.json().allow).toBeUndefined()
  })
  it('issueAuthzGrant: 201 with the matching granter role; a mismatching one is 403 problem+json', async () => {
    const bad = await post('/api/v1/authz/grants', 'tok-fresh', issue({ granterRole: 'council_admin' }))
    expect(bad.statusCode).toBe(403)
    expect(bad.headers['content-type']).toMatch(/problem\+json/)
    expect(bad.json().type).toBe('urn:gremion:problem:granter-role-mismatch')
    const ok = await post('/api/v1/authz/grants', 'tok-fresh', issue())
    expect(ok.statusCode).toBe(201)
    expect(ok.json()).toMatchObject({ grantKind: 'role', key: 'chair', state: 'active', granterKind: 'person', source: 'customer_admin' })
  })
  it('a privileged grant with a stale step-up is 401 with the RFC 9470 challenge', async () => {
    const r = await post('/api/v1/authz/grants', 'tok-stale', issue({ key: 'body_admin', subjectPersonId: w.persons.bob! }))
    expect(r.statusCode).toBe(401)
    expect(String(r.headers['www-authenticate'])).toContain('insufficient_user_authentication')
    expect(String(r.headers['www-authenticate'])).toContain('max_age=300')
  })
  it('listAuthzGrants: the body grants; revoke and revoke-all close them', async () => {
    const list = await app.inject({ method: 'GET', url: `/api/v1/authz/grants?bodyId=${w.bodyA}`, headers: edge(HOST, 'tok-fresh') })
    expect(list.statusCode).toBe(200)
    const grants = list.json().grants as Array<{ grantId: string; subjectPersonId: string; state: string }>
    const aliceGrant = grants.find((g) => g.subjectPersonId === w.persons.alice!)!
    const rev = await post(`/api/v1/authz/grants/${aliceGrant.grantId}/revoke`, 'tok-fresh')
    expect(rev.statusCode).toBe(200)
    expect(rev.json().state).toBe('revoked')
    const again = await post(`/api/v1/authz/grants/${aliceGrant.grantId}/revoke`, 'tok-fresh')
    expect(again.statusCode).toBe(409)
    const all = await post(`/api/v1/authz/persons/${w.persons.admin!}/revoke-all`, 'tok-stale')
    expect(all.statusCode).toBe(401)
  })
  it('listAuthzGrants: a customer-wide granter (council_admin in the verwaltung) lists another body; a body_admin of body A cannot list body B', async () => {
    const wide = await app.inject({ method: 'GET', url: `/api/v1/authz/grants?bodyId=${w.bodyB}`, headers: edge(HOST, 'tok-ca') })
    expect(wide.statusCode).toBe(200)
    const narrow = await app.inject({ method: 'GET', url: `/api/v1/authz/grants?bodyId=${w.bodyB}`, headers: edge(HOST, 'tok-fresh') })
    expect(narrow.statusCode).toBe(403)
  })

  it('listAuthzGrants: a token whose sub is not an active person is 403, not an error and not a list', async () => {
    const r = await app.inject({ method: 'GET', url: `/api/v1/authz/grants?bodyId=${w.bodyA}`, headers: edge(HOST, 'tok-ghost') })
    expect(r.statusCode).toBe(403)
    expect(r.headers['content-type']).toMatch(/problem\+json/)
    expect(r.json().grants).toBeUndefined()
  })
  it('revokeAllAuthzGrants: a customer-wide granter closes the grants of a person in another body; a body_admin of body A is 403 and changes 0 rows', async () => {
    const yan = w.persons.yan!
    const g = await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyB, personId: yan, key: 'member' })
    const narrow = await post(`/api/v1/authz/persons/${yan}/revoke-all`, 'tok-fresh')
    expect(narrow.statusCode).toBe(403)
    expect((await w.db.admin`SELECT state FROM idt.authz_grant WHERE grant_id = ${g}::uuid`)[0]!.state).toBe('active')
    const wide = await post(`/api/v1/authz/persons/${yan}/revoke-all`, 'tok-ca')
    expect(wide.statusCode).toBe(200)
    expect((wide.json().grants as Array<{ grantId: string; state: string }>).map((x) => [x.grantId, x.state])).toEqual([[g, 'revoked']])
    expect((await w.db.admin`SELECT state FROM idt.authz_grant WHERE grant_id = ${g}::uuid`)[0]!.state).toBe('revoked')
  })
  // A derived grant belongs to its membership or tenure: revoke-all closes the directly issued grants only, and the answer names the
  // derived ones that stay open (the roster row each follows, the role it confers); the log carries the count, no ids and no names.
  it('revokeAllAuthzGrants: a person with a live membership and a direct grant is 200, only the direct grant is closed, the derived one stays active and is REPORTED with its origin and role, the log carries the count', async () => {
    const mia = w.persons.mia!
    const unit = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'committee', 'Haushalt')
    const m = await insertMembership(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: unit, personId: mia, validFrom: await dayOffset(w.db.admin, -3) })
    const derived = (await originGrants(w.db.admin, { membershipId: m }))[0]!.grant_id
    const direct = await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyA, personId: mia, key: 'body_admin' })
    const before = rec.logs.length
    const r = await post(`/api/v1/authz/persons/${mia}/revoke-all`, 'tok-ca')
    expect(r.statusCode).toBe(200)
    expect((r.json().grants as Array<{ grantId: string; state: string }>).map((x) => [x.grantId, x.state])).toEqual([[direct, 'revoked']])
    expect(r.json().remainingDerived).toEqual([
      expect.objectContaining({ grantId: derived, key: 'member', source: 'membership_default', originKind: 'membership', originId: m, bodyId: w.bodyA, resourceKind: 'org_unit', resourceId: unit, state: 'active', subjectPersonId: mia }),
    ])
    expect((await w.db.admin`SELECT state FROM idt.authz_grant WHERE grant_id = ${derived}::uuid`)[0]!.state).toBe('active')
    const line = rec.logs.slice(before).find((l) => l.fields && 'remainingDerived' in l.fields)
    expect(line?.fields).toMatchObject({ remainingDerived: 1, operation: 'revokeAllAuthzGrants' })
    expect(JSON.stringify(rec.logs.slice(before))).not.toContain(derived)
    expect(JSON.stringify(rec.logs.slice(before))).not.toContain(mia)
  })
  it('revokeAuthzGrant: a derived grant is a 409 problem (derived-grant), not a 500, and stays active', async () => {
    const noa = w.persons.noa!
    const unit = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'committee', 'Kultur')
    const m = await insertMembership(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: unit, personId: noa, validFrom: await dayOffset(w.db.admin, -3) })
    const derived = (await originGrants(w.db.admin, { membershipId: m }))[0]!.grant_id
    const r = await post(`/api/v1/authz/grants/${derived}/revoke`, 'tok-ca')
    expect(r.statusCode).toBe(409)
    expect(r.headers['content-type']).toMatch(/problem\+json/)
    expect(r.json().type).toBe('urn:gremion:problem:derived-grant')
    expect((await w.db.admin`SELECT state FROM idt.authz_grant WHERE grant_id = ${derived}::uuid`)[0]!.state).toBe('active')
  })
  // the only council admin of the customer: a typed 409 on both revoke routes, never a 500, and the grant stays active
  it('revokeAuthzGrant and revokeAllAuthzGrants: the last council admin is a 409 problem (last-council-admin) and the grant stays active', async () => {
    const [g] = await w.db.admin<{ grant_id: string }[]>`SELECT grant_id::text FROM idt.authz_grant WHERE subject_person_id = ${w.persons.ca!}::uuid AND role_key = 'council_admin' AND state = 'active'`
    const one = await post(`/api/v1/authz/grants/${g!.grant_id}/revoke`, 'tok-ca')
    expect(one.statusCode).toBe(409)
    expect(one.headers['content-type']).toMatch(/problem\+json/)
    expect(one.json().type).toBe('urn:gremion:problem:last-council-admin')
    const all = await post(`/api/v1/authz/persons/${w.persons.ca!}/revoke-all`, 'tok-ca')
    expect(all.statusCode).toBe(409)
    expect(all.headers['content-type']).toMatch(/problem\+json/)
    expect(all.json().type).toBe('urn:gremion:problem:last-council-admin')
    expect((await w.db.admin`SELECT state FROM idt.authz_grant WHERE grant_id = ${g!.grant_id}::uuid`)[0]!.state).toBe('active')
  })
  // 0007 refuses the roster roles from a customer admin; over HTTP that is a 422 problem, not a 500, and nothing is stored
  it('issueAuthzGrant: a roster role (member) cannot be issued by hand, it is a 422 problem and no grant is written', async () => {
    const before = Number((await w.db.admin`SELECT count(*)::int AS n FROM idt.authz_grant WHERE subject_person_id = ${w.persons.bob!}::uuid`)[0]!.n)
    const r = await post('/api/v1/authz/grants', 'tok-fresh', issue({ key: 'member', subjectPersonId: w.persons.bob! }))
    expect(r.statusCode).toBe(422)
    expect(r.headers['content-type']).toMatch(/problem\+json/)
    expect(Number((await w.db.admin`SELECT count(*)::int AS n FROM idt.authz_grant WHERE subject_person_id = ${w.persons.bob!}::uuid`)[0]!.n)).toBe(before)
  })
  it('M-OFF over HTTP: with the votes module off the decision is a positive 200 deny (module_not_enabled), no module is called, kernel and meeting-right decisions are unchanged; back on, the next request allows', async () => {
    const zed = w.persons.zed!
    await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyA, personId: zed, key: 'member' })
    await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyA, personId: zed, key: 'idt.body.read', kind: 'capability' })
    const headers = { host: 'kernel-api:3000', 'x-gremion-module': 'publishing', 'x-internal-auth': SECRET, 'x-tenant-id': w.db.customerId, 'content-type': 'application/json' }
    const ask = async (capability: string) => {
      const r = await app.inject({ method: 'POST', url: '/api/v1/authz/decisions', headers, payload: { subject: 'sub-zed', bodyId: w.bodyA, capability } })
      expect(r.statusCode).toBe(200)
      return r.json()
    }
    const all = fw.enabled.get(w.db.customerId)!
    const calls: string[] = []
    const realFetch = globalThis.fetch
    globalThis.fetch = (async (...a: unknown[]) => {
      calls.push(String(a[0]))
      throw new Error('outbound call')
    }) as never
    try {
      expect((await ask('gov.poll.use')).allow).toBe(true)
      fw.enabled.set(w.db.customerId, all.filter((m) => m.moduleKey !== 'votes'))
      expect(await ask('gov.poll.use')).toEqual({ allow: false, reason: 'module_not_enabled', grantIds: [] })
      expect((await ask('gov.nonpublic.read')).allow).toBe(true)
      expect((await ask('idt.body.read')).allow).toBe(true)
    } finally {
      fw.enabled.set(w.db.customerId, all)
      globalThis.fetch = realFetch
    }
    expect((await ask('gov.poll.use')).allow).toBe(true)
    expect(calls).toEqual([])
  })
})

// usermgmt U4: the role routes through the real app, and the revoke-all answer for a person with an office
describe('roles over HTTP', () => {
  let unitA: string
  let unitB: string
  const patchRole = (url: string, tok: string, payload: unknown) => app.inject({ method: 'PATCH', url, headers: bearer(tok), payload: payload as never })
  beforeAll(async () => {
    unitA = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'committee', 'Rollen A')
    unitB = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyB, 'committee', 'Rollen B')
  })

  it('createRole: a committee admin creates a role in their committee (201, cr_ key, owner and body scope), a statute-bound right is a 422, another body is a 403 unit-scope', async () => {
    const ok = await post('/api/v1/roles', 'tok-fresh', { unitId: unitA, labelDe: 'Kasse', labelEn: 'Cash', capabilityKeys: ['gov.nonpublic.read', 'newsletter.manage'] })
    expect(ok.statusCode).toBe(201)
    expect(ok.json()).toMatchObject({ scopeLevel: 'body', origin: 'customer_defined', state: 'active', ownerOrgUnitId: unitA, privileged: false, capabilityKeys: ['gov.nonpublic.read', 'newsletter.manage'] })
    expect(ok.json().roleKey).toMatch(/^cr_[0-9a-f]{12}$/)
    const statute = await post('/api/v1/roles', 'tok-fresh', { unitId: unitA, labelDe: 'X', labelEn: 'X', capabilityKeys: ['gov.vote.cast'] })
    expect(statute.statusCode).toBe(422)
    expect(statute.json().type).toBe('urn:gremion:problem:statute-bound-refused')
    const other = await post('/api/v1/roles', 'tok-fresh', { unitId: unitB, labelDe: 'X', labelEn: 'X', capabilityKeys: ['gov.nonpublic.read'] })
    expect(other.statusCode).toBe(403)
    expect(other.json().type).toBe('urn:gremion:problem:unit-scope')
  })
  it('updateRole and retireRole: a change is visible on the next call, the built-in roles are immutable (403), a retired role is 409 on retire again', async () => {
    const made = await post('/api/v1/roles', 'tok-ca', { unitId: unitA, labelDe: 'Neu', labelEn: 'New', capabilityKeys: ['gov.nonpublic.read'] })
    expect(made.statusCode).toBe(201)
    const key = made.json().roleKey as string
    const upd = await patchRole(`/api/v1/roles/${key}`, 'tok-ca', { labelEn: 'Renamed', capabilityKeys: ['gov.nonpublic.read', 'brd.card.own'] })
    expect(upd.statusCode).toBe(200)
    expect(upd.json()).toMatchObject({ labelEn: 'Renamed', capabilityKeys: ['brd.card.own', 'gov.nonpublic.read'], ownerOrgUnitId: unitA, scopeLevel: 'body' })
    const owner = await patchRole(`/api/v1/roles/${key}`, 'tok-ca', { unitId: unitB })
    expect(owner.statusCode).toBe(400)
    const vendor = await patchRole('/api/v1/roles/member', 'tok-ca', { labelEn: 'Changed' })
    expect(vendor.statusCode).toBe(403)
    expect(vendor.json().type).toBe('urn:gremion:problem:role-vendor-immutable')
    const ret = await post(`/api/v1/roles/${key}/retire`, 'tok-ca')
    expect(ret.statusCode).toBe(200)
    expect(ret.json().state).toBe('retired')
    expect((await post(`/api/v1/roles/${key}/retire`, 'tok-ca')).statusCode).toBe(409)
  })
  it('a token whose sub is not an active person gets 403 on the role routes, and nothing is written', async () => {
    const before = Number((await w.db.admin`SELECT count(*)::int AS n FROM idt.role`)[0]!.n)
    const r = await post('/api/v1/roles', 'tok-ghost', { unitId: unitA, labelDe: 'X', labelEn: 'X', capabilityKeys: [] })
    expect(r.statusCode).toBe(403)
    expect(Number((await w.db.admin`SELECT count(*)::int AS n FROM idt.role`)[0]!.n)).toBe(before)
  })
})
