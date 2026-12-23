// U4 (usermgmt, Review Focus 3) the guardrails of the grant path, one case per rule with the problem type asserted. Every refusal
// leaves 0 rows and sits beside the neighbouring case that must still succeed, so a guard that refuses everything cannot pass.
// Order of the rules (plan U4): (1) self grant, (2) the key, (3) the roster facts and the roster's own roles, (4) authority in the
// committee, (5) the administrator roles, (6) rights an administrator hands out, (7) reach.
import { RIGHTS } from '@gremion/rights'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { GrantError } from '../../src/authz/errors.ts'
import { issueGrant, revokeAllForPerson, revokeGrant, type GrantDeps, type Granter } from '../../src/authz/grants.ts'
import { decideScoped } from '../../src/authz/pdp.ts'
import { createRole } from '../../src/authz/roles.ts'
import { uuidv7 } from './db.ts'
import { buildWorld, dayOffset, insertMembership, insertOrgUnit, insertPerson, insertSeat, insertTenure, makeRegistry, seedGrant, type World } from './world.ts'

let w: World
let u1: string
let u2: string
const reg = makeRegistry(['publishing', 'votes', 'board', 'calendar', 'finance', 'elections', 'content', 'files', 'messaging', 'handover', 'vault'])
const NOW = () => Math.floor(Date.now() / 1000)
const deps: GrantDeps = { enabledModules: reg.read }
const claims = (sub: string, o: Record<string, unknown> = {}): Granter => ({ kind: 'person', claims: { sub, acr: 'loa2', auth_time: NOW() - 10, ...o } })
const actorOf = (sub: string) => ({ kind: 'person' as const, claims: { sub, acr: 'loa2', auth_time: NOW() - 10 } })
const refused = async (p: Promise<unknown>): Promise<GrantError> => {
  try {
    await p
  } catch (e) {
    if (e instanceof GrantError) return e
    throw e
  }
  throw new Error('expected a GrantError, the call succeeded')
}
const outcome = async (p: Promise<unknown>) => {
  const e = await refused(p)
  return [e.code, e.status]
}
const count = async () => Number((await w.db.admin`SELECT count(*)::int AS n FROM idt.authz_grant`)[0]!.n)
const grantReq = (o: Record<string, unknown> = {}) => ({ bodyId: w.bodyA, subjectPersonId: w.persons.target!, grantKind: 'role' as const, key: 'chair', granterRole: 'body_admin', ...o })

beforeAll(async () => {
  w = await buildWorld('guardrails', undefined, ['ca', 'ca2', 'adm1', 'target', 'tgt2', 'voter', 'nonvoter'])
  u1 = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'committee', 'Haushalt')
  u2 = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'committee', 'Kultur')
  await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.verwaltung, personId: w.persons.ca!, key: 'council_admin' })
  // a committee admin: body_admin held for ONE committee (resource = the unit)
  await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyA, personId: w.persons.adm1!, key: 'body_admin', resource: { kind: 'org_unit', id: u1 } })
})
afterAll(async () => {
  await w?.db.close()
})

describe('(1) nobody grants themselves anything', () => {
  it('a council admin granting themselves member is self_grant, before any other rule; a grant to another person goes through', async () => {
    const before = await count()
    expect(await outcome(issueGrant(w.db.app, deps, w.db.customerId, claims('sub-ca'), grantReq({ key: 'member', subjectPersonId: w.persons.ca!, granterRole: 'council_admin' })))).toEqual(['self_grant', 403])
    expect(await outcome(issueGrant(w.db.app, deps, w.db.customerId, claims('sub-ca'), grantReq({ key: 'chair', subjectPersonId: w.persons.ca!, granterRole: 'council_admin' })))).toEqual(['self_grant', 403])
    expect(await count()).toBe(before)
    const ok = await issueGrant(w.db.app, deps, w.db.customerId, claims('sub-ca'), grantReq({ granterRole: 'council_admin' }))
    expect(ok.role_key).toBe('chair')
  })
})

describe('(7) a committee admin reaches their committee only', () => {
  const asU1 = (o: Record<string, unknown>) => grantReq({ resource: { kind: 'org_unit', id: u1 }, ...o })
  it('granting body_admin on their own committee is allowed (the neighbouring case)', async () => {
    const g = await issueGrant(w.db.app, deps, w.db.customerId, claims('sub-adm1'), asU1({ key: 'body_admin', subjectPersonId: w.persons.tgt2! }))
    expect([g.role_key, g.resource_id]).toEqual(['body_admin', u1])
  })
  it('granting body_admin on ANOTHER committee of the same body is unit_scope, 0 rows', async () => {
    const before = await count()
    expect(await outcome(issueGrant(w.db.app, deps, w.db.customerId, claims('sub-adm1'), grantReq({ key: 'body_admin', resource: { kind: 'org_unit', id: u2 } })))).toEqual(['unit_scope', 403])
    expect(await outcome(issueGrant(w.db.app, deps, w.db.customerId, claims('sub-adm1'), grantReq({ key: 'body_admin' })))).toEqual(['unit_scope', 403])
    expect(await count()).toBe(before)
  })
  it('granting council_admin is admin_reach, 0 rows', async () => {
    const before = await count()
    expect(await outcome(issueGrant(w.db.app, deps, w.db.customerId, claims('sub-adm1'), grantReq({ bodyId: w.verwaltung, key: 'council_admin', granterRole: 'body_admin' })))).toEqual(['admin_reach', 403])
    expect(await outcome(issueGrant(w.db.app, deps, w.db.customerId, claims('sub-adm1'), asU1({ key: 'it_admin' })))).toEqual(['admin_reach', 403])
    expect(await count()).toBe(before)
  })
  it('revoking: their own committee yes, another committee unit_scope', async () => {
    const own = await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyA, personId: w.persons.tgt2!, key: 'chair', resource: { kind: 'org_unit', id: u1 } })
    const other = await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyA, personId: w.persons.tgt2!, key: 'chair', resource: { kind: 'org_unit', id: u2 } })
    expect(await outcome(revokeGrant(w.db.app, deps, w.db.customerId, claims('sub-adm1'), other))).toEqual(['unit_scope', 403])
    expect((await revokeGrant(w.db.app, deps, w.db.customerId, claims('sub-adm1'), own)).state).toBe('revoked')
  })
})

describe('(5) the administrator roles and the step-up', () => {
  it('an administrator grant with a 400-second-old auth_time is 401 insufficient_user_authentication; a fresh one is allowed', async () => {
    const before = await count()
    const req = grantReq({ key: 'body_admin', granterRole: 'council_admin', subjectPersonId: w.persons.tgt2!, bodyId: w.bodyB })
    const e = await refused(issueGrant(w.db.app, deps, w.db.customerId, claims('sub-ca', { auth_time: NOW() - 400 }), req))
    expect([e.code, e.status]).toEqual(['insufficient_user_authentication', 401])
    expect(await count()).toBe(before)
    expect((await issueGrant(w.db.app, deps, w.db.customerId, claims('sub-ca', { auth_time: NOW() - 100 }), req)).role_key).toBe('body_admin')
  })
})

describe('(3) a fact of the roster is never granted', () => {
  it('a capability grant of gov.vote.cast (any of the four) is statute_bound_refused, a neighbouring right is allowed', async () => {
    const before = await count()
    for (const key of ['gov.vote.cast', 'gov.quorum.count', 'gov.office.hold', 'gov.portfolio.hold']) {
      expect(await outcome(issueGrant(w.db.app, deps, w.db.customerId, claims('sub-ca'), grantReq({ grantKind: 'capability', key, granterRole: 'council_admin' }))), key).toEqual(['statute_bound_refused', 422])
    }
    expect(await count()).toBe(before)
    const ok = await issueGrant(w.db.app, deps, w.db.customerId, claims('sub-ca'), grantReq({ grantKind: 'capability', key: 'gov.nonpublic.read', granterRole: 'council_admin' }))
    expect(ok.capability_key).toBe('gov.nonpublic.read')
  })
  it('a customer_admin-source grant of a roster role (member, helper, initiative_member, initiative_lead) is statute_bound_refused', async () => {
    const before = await count()
    for (const key of ['member', 'helper', 'initiative_member', 'initiative_lead']) {
      expect(await outcome(issueGrant(w.db.app, deps, w.db.customerId, claims('sub-ca'), grantReq({ key, granterRole: 'council_admin' }))), key).toEqual(['statute_bound_refused', 422])
    }
    expect(await count()).toBe(before)
  })
  it('the decision point: a voting member of the unit holds gov.vote.cast with no grant of it, a non-voting member holding the member grant does not', async () => {
    const from = await dayOffset(w.db.admin, -5)
    await insertMembership(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: u1, personId: w.persons.voter!, kind: 'elected_member', voting: true, validFrom: from })
    await insertMembership(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: u1, personId: w.persons.nonvoter!, kind: 'elected_member', voting: false, validFrom: from })
    const ask = async (p: string, cap: string, unit = u1) => (await decideScoped(w.db.app, reg.read, { customerId: w.db.customerId, subject: { personId: p }, capability: cap, scope: { unit } })).allow
    expect(await ask(w.persons.voter!, 'gov.vote.cast')).toBe(true)
    expect(await ask(w.persons.voter!, 'gov.quorum.count')).toBe(true)
    expect(await ask(w.persons.nonvoter!, 'gov.nonpublic.read')).toBe(true) // the member grant is there and works for what it carries
    expect(await ask(w.persons.nonvoter!, 'gov.vote.cast')).toBe(false)
    expect(await ask(w.persons.nonvoter!, 'gov.quorum.count')).toBe(false)
    expect(await ask(w.persons.voter!, 'gov.vote.cast', u2)).toBe(false) // another committee
  })
})

describe('(6) a bare capability grant: any unit-level, non-roster, non-customer-bundle right inside the granter\'s scope, held or not', () => {
  // the plan's clause (6): a granter hands out what an administrator never holds himself (content.author, elections.create, ...)
  const BARE = RIGHTS.filter((r) => r.level === 'u' && !r.statuteBound && !r.customerOnlyBundle).map((r) => r.key)
  it('the set is not empty and holds the eleven rights no vendor bundle carries', () => {
    for (const k of ['content.author', 'content.publish', 'elections.create', 'cal.event.manage', 'gov.poll.create', 'messages.rooms.manage']) expect(BARE, k).toContain(k)
  })
  for (const [who, sub, role] of [['a council admin', 'sub-ca', 'council_admin'], ['a committee admin (body_admin of the committee)', 'sub-adm1', 'body_admin']] as const) {
    it(`${who} grants every one of them as a bare capability for the committee, and revokes it again`, async () => {
      const subject = uuidv7()
      await insertPerson(w.db.admin, w.db.customerId, subject, `sub-bare-${role}`)
      const refusals: string[] = []
      const issued: string[] = []
      for (const key of BARE) {
        try {
          const g = await issueGrant(w.db.app, deps, w.db.customerId, claims(sub), grantReq({ grantKind: 'capability', key, granterRole: role, subjectPersonId: subject, resource: { kind: 'org_unit', id: u1 } }))
          issued.push(g.grant_id)
        } catch (e) {
          refusals.push(`${key}:${e instanceof GrantError ? e.code : String(e)}`)
        }
      }
      expect(refusals).toEqual([])
      expect(issued).toHaveLength(BARE.length)
      expect((await revokeGrant(w.db.app, deps, w.db.customerId, claims(sub), issued[0]!)).state).toBe('revoked')
    })
  }
  it('the exemption stops at unit-level rights: customer-level, any-unit and customer-bundle rights stay refused for a committee admin, the roster facts stay statute_bound_refused', async () => {
    const before = await count()
    for (const key of ['idt.module.switch', 'idt.settings.manage', 'idt.retained.read', 'files.retained.read', 'fin.expense.approve']) {
      expect(await outcome(issueGrant(w.db.app, deps, w.db.customerId, claims('sub-adm1'), grantReq({ grantKind: 'capability', key, granterRole: 'body_admin', resource: { kind: 'org_unit', id: u1 } }))), key).toEqual(['granter_role_mismatch', 403])
    }
    expect(await outcome(issueGrant(w.db.app, deps, w.db.customerId, claims('sub-adm1'), grantReq({ grantKind: 'capability', key: 'gov.office.hold', granterRole: 'body_admin', resource: { kind: 'org_unit', id: u1 } })))).toEqual(['statute_bound_refused', 422])
    expect(await count()).toBe(before)
  })
  it('in the verwaltung (customer-level authority) a bare unit-level right is granted by a council admin only, not by an it admin', async () => {
    const itAdm = uuidv7()
    await insertPerson(w.db.admin, w.db.customerId, itAdm, 'sub-it-bare')
    await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.verwaltung, personId: itAdm, key: 'it_admin' })
    const subject = uuidv7()
    await insertPerson(w.db.admin, w.db.customerId, subject, 'sub-bare-verwaltung')
    const req = (role: string) => grantReq({ bodyId: w.verwaltung, grantKind: 'capability', key: 'content.author', granterRole: role, subjectPersonId: subject })
    expect(await outcome(issueGrant(w.db.app, deps, w.db.customerId, claims('sub-it-bare'), req('it_admin')))).toEqual(['granter_role_mismatch', 403])
    expect((await issueGrant(w.db.app, deps, w.db.customerId, claims('sub-ca'), req('council_admin'))).capability_key).toBe('content.author')
  })
})

describe('customer-defined roles are known to the grant path (a council admin granting a custom role or an office bundle)', () => {
  it('a council admin who does not hold newsletter.manage grants a custom role carrying it inside the committee (201), and the holder then holds it', async () => {
    const role = await createRole(w.db.app, deps, w.db.customerId, actorOf('sub-ca'), { unitId: u1, labelDe: 'Presse', labelEn: 'Press', capabilityKeys: ['newsletter.manage'] })
    const g = await issueGrant(w.db.app, deps, w.db.customerId, claims('sub-ca'), grantReq({ key: role.roleKey, granterRole: 'council_admin', resource: { kind: 'org_unit', id: u1 } }))
    expect([g.role_key, g.resource_id]).toEqual([role.roleKey, u1])
    expect((await decideScoped(w.db.app, reg.read, { customerId: w.db.customerId, subject: { personId: w.persons.target! }, capability: 'newsletter.manage', scope: { unit: u1 } })).allow).toBe(true)
  })
  it('a committee admin grants the roles of their own committee, not the roles of another (role_owner_scope when named for the wrong committee, 0 rows)', async () => {
    const mine = await createRole(w.db.app, deps, w.db.customerId, actorOf('sub-adm1'), { unitId: u1, labelDe: 'Kasse', labelEn: 'Cash', capabilityKeys: ['gov.nonpublic.read'] })
    const before = await count()
    const e = await refused(issueGrant(w.db.app, deps, w.db.customerId, claims('sub-adm1'), grantReq({ key: mine.roleKey, subjectPersonId: w.persons.tgt2!, resource: { kind: 'org_unit', id: u2 } })))
    expect(['unit_scope', 'role_owner_scope']).toContain(e.code)
    expect(await count()).toBe(before)
    const ok = await issueGrant(w.db.app, deps, w.db.customerId, claims('sub-adm1'), grantReq({ key: mine.roleKey, subjectPersonId: w.persons.tgt2!, resource: { kind: 'org_unit', id: u1 } }))
    expect(ok.role_key).toBe(mine.roleKey)
  })
  it('a role owned by one committee, granted by a customer-wide admin without that committee: role_owner_scope (422), 0 rows; a retired or unknown custom role is unknown_key', async () => {
    const role = await createRole(w.db.app, deps, w.db.customerId, actorOf('sub-ca'), { unitId: u1, labelDe: 'Eigen', labelEn: 'Own', capabilityKeys: ['gov.nonpublic.read'] })
    const before = await count()
    expect(await outcome(issueGrant(w.db.app, deps, w.db.customerId, claims('sub-ca'), grantReq({ key: role.roleKey, granterRole: 'council_admin', resource: { kind: 'org_unit', id: u2 } })))).toEqual(['role_owner_scope', 422])
    expect(await outcome(issueGrant(w.db.app, deps, w.db.customerId, claims('sub-ca'), grantReq({ key: role.roleKey, granterRole: 'council_admin' })))).toEqual(['role_owner_scope', 422])
    expect(await outcome(issueGrant(w.db.app, deps, w.db.customerId, claims('sub-ca'), grantReq({ key: 'cr_ffffffffffff', granterRole: 'council_admin' })))).toEqual(['unknown_key', 422])
    await w.db.admin`UPDATE idt.role SET state = 'retired' WHERE role_key = ${role.roleKey}`
    expect(await outcome(issueGrant(w.db.app, deps, w.db.customerId, claims('sub-ca'), grantReq({ key: role.roleKey, granterRole: 'council_admin', resource: { kind: 'org_unit', id: u1 } })))).toEqual(['unknown_key', 422])
    expect(await count()).toBe(before)
  })
  it('revoking a grant of a customer-defined role (an office bundle) by a council admin is allowed, not a role mismatch', async () => {
    const role = await createRole(w.db.app, deps, w.db.customerId, actorOf('sub-ca'), { unitId: u2, labelDe: 'Amt', labelEn: 'Office', capabilityKeys: ['cal.event.manage'] })
    const g = await issueGrant(w.db.app, deps, w.db.customerId, claims('sub-ca'), grantReq({ key: role.roleKey, granterRole: 'council_admin', resource: { kind: 'org_unit', id: u2 } }))
    expect((await revokeGrant(w.db.app, deps, w.db.customerId, claims('sub-ca'), g.grant_id)).state).toBe('revoked')
  })
})

describe('(8) the last council admin', () => {
  it('revoking the only council_admin grant is last_council_admin (409); with a second holder it succeeds', async () => {
    const [mine] = await w.db.admin<{ grant_id: string }[]>`SELECT grant_id::text FROM idt.authz_grant WHERE subject_person_id = ${w.persons.ca!}::uuid AND role_key = 'council_admin' AND state = 'active'`
    expect(await outcome(revokeGrant(w.db.app, deps, w.db.customerId, claims('sub-ca'), mine!.grant_id))).toEqual(['last_council_admin', 409])
    await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.verwaltung, personId: w.persons.ca2!, key: 'council_admin' })
    expect((await revokeGrant(w.db.app, deps, w.db.customerId, claims('sub-ca2'), mine!.grant_id)).state).toBe('revoked')
    // restore the world for the cases below: a council admin again
    await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.verwaltung, personId: w.persons.ca!, key: 'council_admin' })
  })
})

describe('revoke-all names the derived grants that stay open, with their origin and role', () => {
  it('a person with a tenure (office) and a membership: the direct grant is closed, both derived grants stay and are listed by origin (tenure, membership) and role', async () => {
    const p = uuidv7()
    await insertPerson(w.db.admin, w.db.customerId, p, 'sub-office')
    const bundle = await createRole(w.db.app, deps, w.db.customerId, actorOf('sub-ca'), { unitId: u1, labelDe: 'Vorsitz', labelEn: 'Chair', capabilityKeys: ['gov.meeting.chair'] })
    const seat = await insertSeat(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: u1, title: 'Vorsitz', conferredRoleKey: bundle.roleKey })
    const from = await dayOffset(w.db.admin, -4)
    const tenure = await insertTenure(w.db.admin, w.db.customerId, { bodyId: w.bodyA, seatId: seat, personId: p, startsOn: from })
    const membership = await insertMembership(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: u1, personId: p, validFrom: from })
    const direct = await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyA, personId: p, key: 'chair', resource: { kind: 'org_unit', id: u1 } })
    const r = await revokeAllForPerson(w.db.app, deps, w.db.customerId, claims('sub-ca'), p)
    expect(r.closed.map((g) => g.grant_id)).toEqual([direct])
    const byOrigin = Object.fromEntries(r.remainingDerived.map((d) => [d.origin_tenure_id ? 'tenure' : 'membership', d]))
    expect(byOrigin.tenure).toMatchObject({ origin_tenure_id: tenure, role_key: bundle.roleKey, source: 'seat_tenure' })
    expect(byOrigin.membership).toMatchObject({ origin_membership_id: membership, role_key: 'member', source: 'membership_default' })
  })
  it('a committee admin is told of the derived grants of THEIR committee only (no oracle for the other committees of the body)', async () => {
    const q = uuidv7()
    await insertPerson(w.db.admin, w.db.customerId, q, 'sub-two-units')
    const from = await dayOffset(w.db.admin, -4)
    const inU1 = await insertMembership(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: u1, personId: q, kind: 'non_voting_helper', validFrom: from })
    const inU2 = await insertMembership(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: u2, personId: q, kind: 'non_voting_helper', validFrom: from })
    await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyA, personId: q, key: 'chair', resource: { kind: 'org_unit', id: u1 } })
    const r = await revokeAllForPerson(w.db.app, deps, w.db.customerId, claims('sub-adm1'), q)
    expect(r.closed).toHaveLength(1)
    expect(r.remainingDerived.map((d) => d.origin_membership_id)).toEqual([inU1])
    expect(r.remainingDerived.map((d) => d.origin_membership_id)).not.toContain(inU2)
  })
})

describe('a grant for a committee names a committee OF THE BODY the grant is made in (the unit proof of decideInOrgUnit)', () => {
  it('a standing body admin of body A cannot issue a grant in body A for a committee of body B, by a vendor role or by the own role of the committee; the neighbour inside the body goes through', async () => {
    const other = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyB, 'committee', 'Fremd')
    const standing = uuidv7()
    await insertPerson(w.db.admin, w.db.customerId, standing, 'sub-standing')
    await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyA, personId: standing, key: 'body_admin' })
    const owned = await createRole(w.db.app, deps, w.db.customerId, actorOf('sub-ca'), { unitId: other, labelDe: 'Fremdrolle', labelEn: 'Foreign', capabilityKeys: ['gov.nonpublic.read'] })
    const before = await count()
    expect(await outcome(issueGrant(w.db.app, deps, w.db.customerId, claims('sub-standing'), grantReq({ key: owned.roleKey, resource: { kind: 'org_unit', id: other } })))).toEqual(['unit_scope', 403])
    expect(await outcome(issueGrant(w.db.app, deps, w.db.customerId, claims('sub-standing'), grantReq({ key: 'chair', resource: { kind: 'org_unit', id: other } })))).toEqual(['unit_scope', 403])
    // a customer-wide administrator is held to the same proof
    expect(await outcome(issueGrant(w.db.app, deps, w.db.customerId, claims('sub-ca'), grantReq({ key: 'chair', granterRole: 'council_admin', resource: { kind: 'org_unit', id: other } })))).toEqual(['unit_scope', 403])
    expect(await count()).toBe(before)
    const ok = await issueGrant(w.db.app, deps, w.db.customerId, claims('sub-standing'), grantReq({ key: 'chair', resource: { kind: 'org_unit', id: u1 } }))
    expect(ok.resource_id).toBe(u1)
  })
})

describe('revoking a grant of a privileged customer-defined role needs the step-up, as granting does', () => {
  it('a stale auth_time is 401 insufficient_user_authentication and the grant stays; a fresh one revokes', async () => {
    const role = await createRole(w.db.app, deps, w.db.customerId, actorOf('sub-ca'), { unitId: u1, labelDe: 'Verwalter', labelEn: 'Manager', capabilityKeys: ['idt.membership.manage'] })
    expect(role.privileged).toBe(true)
    const g = await issueGrant(w.db.app, deps, w.db.customerId, claims('sub-ca'), grantReq({ key: role.roleKey, granterRole: 'council_admin', subjectPersonId: w.persons.tgt2!, resource: { kind: 'org_unit', id: u1 } }))
    const e = await refused(revokeGrant(w.db.app, deps, w.db.customerId, claims('sub-ca', { auth_time: NOW() - 900 }), g.grant_id))
    expect([e.code, e.status]).toEqual(['insufficient_user_authentication', 401])
    expect((await w.db.admin`SELECT state FROM idt.authz_grant WHERE grant_id = ${g.grant_id}::uuid`)[0]!.state).toBe('active')
    expect((await revokeGrant(w.db.app, deps, w.db.customerId, claims('sub-ca'), g.grant_id)).state).toBe('revoked')
  })
})
