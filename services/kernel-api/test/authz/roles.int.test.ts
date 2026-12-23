// U4 (usermgmt) the role domain: customer-defined roles and office bundles. Review Focus 2 (removal is immediate: a retired role or a
// removed right changes the holder's very next decision) and 3 (guardrail escapes: statute-bound keys, admin reach, self grant, reach
// into another committee, a customer-wide role). Every refusal first sits beside the neighbouring case that must still succeed.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { GrantError } from '../../src/authz/errors.ts'
import { issueGrant, type GrantDeps, type Granter } from '../../src/authz/grants.ts'
import { decideScoped } from '../../src/authz/pdp.ts'
import { createRole, createRoleInTx, retireRole, updateRole, type RoleActor } from '../../src/authz/roles.ts'
import { inCustomerTx } from '../../src/authz/tx.ts'
import { buildWorld, dayOffset, insertMembership, insertOrgUnit, insertSeat, insertTenure, makeRegistry, seedGrant, type World } from './world.ts'

let w: World
let u1: string
let u2: string
const reg = makeRegistry(['publishing', 'votes', 'board', 'calendar', 'finance', 'elections', 'content', 'files', 'messaging', 'handover', 'vault'])
const NOW = () => Math.floor(Date.now() / 1000)
const deps: GrantDeps = { enabledModules: reg.read }
const actor = (sub: string, o: Record<string, unknown> = {}): RoleActor => ({ kind: 'person', claims: { sub, acr: 'loa2', auth_time: NOW() - 10, ...o } })
const granter = (sub: string): Granter => ({ kind: 'person', claims: { sub, acr: 'loa2', auth_time: NOW() - 10 } })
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
const roleCount = async () => Number((await w.db.admin`SELECT count(*)::int AS n FROM idt.role`)[0]!.n)
const may = async (personId: string, capability: string, unit = u1) =>
  (await decideScoped(w.db.app, reg.read, { customerId: w.db.customerId, subject: { personId }, capability, scope: { unit } })).allow
const create = (sub: string, o: Partial<Parameters<typeof createRole>[4]> = {}) =>
  createRole(w.db.app, deps, w.db.customerId, actor(sub), { unitId: u1, labelDe: 'Kasse', labelEn: 'Cash', capabilityKeys: ['gov.nonpublic.read'], ...o })

beforeAll(async () => {
  w = await buildWorld('roles', undefined, ['ca', 'ca2', 'it', 'adm1', 'adm2', 'holder', 'plain'])
  u1 = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'committee', 'Haushalt')
  u2 = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyB, 'committee', 'Technik')
  await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.verwaltung, personId: w.persons.ca!, key: 'council_admin' })
  await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.verwaltung, personId: w.persons.ca2!, key: 'council_admin' })
  await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.verwaltung, personId: w.persons.it!, key: 'it_admin' })
  await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyA, personId: w.persons.adm1!, key: 'body_admin', resource: { kind: 'org_unit', id: u1 } })
  await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyB, personId: w.persons.adm2!, key: 'body_admin', resource: { kind: 'org_unit', id: u2 } })
})
afterAll(async () => {
  await w?.db.close()
})

describe('createRole', () => {
  it('mints cr_<12 hex>, owner and body scope from the committee, the rights as given (sorted, once), privileged only with a privileged right', async () => {
    const r = await create('sub-adm1', { capabilityKeys: ['newsletter.manage', 'gov.nonpublic.read', 'newsletter.manage'] })
    expect(r.roleKey).toMatch(/^cr_[0-9a-f]{12}$/)
    expect(r).toMatchObject({ scopeLevel: 'body', ownerOrgUnitId: u1, origin: 'customer_defined', state: 'active', privileged: false, capabilityKeys: ['gov.nonpublic.read', 'newsletter.manage'] })
    const priv = await create('sub-ca', { capabilityKeys: ['idt.membership.manage'] })
    expect(priv.privileged).toBe(true)
  })
  it('a statute-bound right in a bundle is statute_bound_refused (422), 0 rows; an unknown right is unknown_key; the neighbour is accepted', async () => {
    const before = await roleCount()
    for (const k of ['gov.vote.cast', 'gov.quorum.count', 'gov.office.hold', 'gov.portfolio.hold']) {
      expect(await outcome(create('sub-ca', { capabilityKeys: [k] })), k).toEqual(['statute_bound_refused', 422])
    }
    expect(await outcome(create('sub-ca', { capabilityKeys: ['no.such.right'] }))).toEqual(['unknown_key', 422])
    expect(await roleCount()).toBe(before)
    expect((await create('sub-ca', { capabilityKeys: ['gov.nonpublic.read'] })).roleKey).toBeTruthy()
  })
  it('reach: a committee admin creates in their own committee only (unit_scope elsewhere), a customer-wide role needs a customer-wide admin, a person with no rights is forbidden', async () => {
    const before = await roleCount()
    expect(await outcome(create('sub-adm1', { unitId: u2 }))).toEqual(['unit_scope', 403])
    expect(await outcome(createRole(w.db.app, deps, w.db.customerId, actor('sub-adm1'), { labelDe: 'W', labelEn: 'W', capabilityKeys: [] }))).toEqual(['unit_scope', 403])
    expect(await outcome(create('sub-plain'))).toEqual(['forbidden', 403])
    expect(await roleCount()).toBe(before)
    const wide = await createRole(w.db.app, deps, w.db.customerId, actor('sub-ca'), { labelDe: 'Wide', labelEn: 'Wide', capabilityKeys: ['content.view'] })
    expect([wide.scopeLevel, wide.ownerOrgUnitId]).toEqual(['customer', null])
    expect((await create('sub-adm2', { unitId: u2 })).ownerOrgUnitId).toBe(u2)
  })
  it('rights only a customer-wide admin hands out (fin.*, the retained readers): a committee admin gets admin_reach, a council admin succeeds', async () => {
    const before = await roleCount()
    for (const k of ['fin.expense.approve', 'idt.retained.read', 'files.retained.read']) {
      expect(await outcome(create('sub-adm1', { capabilityKeys: [k] })), k).toEqual(['admin_reach', 403])
      expect((await create('sub-ca', { capabilityKeys: [k] })).capabilityKeys).toEqual([k])
    }
    expect(await roleCount()).toBe(before + 3)
  })
  it('a privileged right in a bundle needs a fresh step-up (401), the same bundle with a fresh one is created', async () => {
    const before = await roleCount()
    for (const stale of [{ auth_time: NOW() - 900 }, { acr: 'loa1' }]) {
      const e = await refused(createRole(w.db.app, deps, w.db.customerId, actor('sub-ca', stale), { unitId: u1, labelDe: 'P', labelEn: 'P', capabilityKeys: ['idt.membership.manage'] }))
      expect([e.code, e.status]).toEqual(['insufficient_user_authentication', 401])
    }
    expect(await roleCount()).toBe(before)
    expect((await create('sub-ca', { capabilityKeys: ['idt.membership.manage'] })).privileged).toBe(true)
  })
  it('a token whose subject is no active person is forbidden and nothing is written', async () => {
    const before = await roleCount()
    expect(await outcome(create('sub-nobody'))).toEqual(['forbidden', 403])
    expect(await roleCount()).toBe(before)
  })
  it('the office bundle of a seat is the same domain function (key prefix ofc, owned by the seat committee) and the seat guard accepts it', async () => {
    const bundle = await inCustomerTx(w.db.app, w.db.customerId, (tx) =>
      createRoleInTx(tx, deps, w.db.customerId, actor('sub-ca'), { unitId: u1, labelDe: 'Schatz', labelEn: 'Treasurer', capabilityKeys: ['gov.nonpublic.read'] }, 'ofc'))
    expect(bundle.roleKey).toMatch(/^ofc_[0-9a-f]{12}$/)
    expect(await insertSeat(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: u1, title: 'Schatzmeister', conferredRoleKey: bundle.roleKey })).toBeTruthy()
  })
})

describe('updateRole', () => {
  it('a change reaches the holder on the very next decision, in both directions', async () => {
    const r = await create('sub-adm1', { capabilityKeys: ['newsletter.manage'] })
    await issueGrant(w.db.app, deps, w.db.customerId, granter('sub-adm1'), { bodyId: w.bodyA, subjectPersonId: w.persons.holder!, grantKind: 'role', key: r.roleKey, granterRole: 'body_admin', resource: { kind: 'org_unit', id: u1 } })
    expect(await may(w.persons.holder!, 'newsletter.manage')).toBe(true)
    expect(await may(w.persons.holder!, 'gov.agenda_item.propose')).toBe(false)
    const up = await updateRole(w.db.app, deps, w.db.customerId, actor('sub-adm1'), r.roleKey, { capabilityKeys: ['gov.agenda_item.propose'] })
    expect(up.capabilityKeys).toEqual(['gov.agenda_item.propose'])
    expect(await may(w.persons.holder!, 'newsletter.manage')).toBe(false)
    expect(await may(w.persons.holder!, 'gov.agenda_item.propose')).toBe(true)
  })
  it('the owner and the scope never change: the row after an update has the owner and scope it was created with', async () => {
    const r = await create('sub-ca')
    const up = await updateRole(w.db.app, deps, w.db.customerId, actor('sub-ca'), r.roleKey, { labelEn: 'Renamed', capabilityKeys: ['brd.card.own'] })
    expect([up.ownerOrgUnitId, up.scopeLevel, up.labelEn]).toEqual([u1, 'body', 'Renamed'])
    const row = (await w.db.admin<{ owner_org_unit_id: string; scope_level: string }[]>`SELECT owner_org_unit_id::text, scope_level FROM idt.role WHERE role_key = ${r.roleKey}`)[0]!
    expect([row.owner_org_unit_id, row.scope_level]).toEqual([u1, 'body'])
  })
  it('a vendor role is immutable (role_vendor_immutable), also for a council admin; a retired role is not open', async () => {
    for (const key of ['member', 'body_admin', 'council_admin', 'finance']) {
      expect(await outcome(updateRole(w.db.app, deps, w.db.customerId, actor('sub-ca'), key, { labelEn: 'X' })), key).toEqual(['role_vendor_immutable', 403])
      expect(await outcome(retireRole(w.db.app, deps, w.db.customerId, actor('sub-ca'), key)), key).toEqual(['role_vendor_immutable', 403])
    }
    const r = await create('sub-ca')
    await retireRole(w.db.app, deps, w.db.customerId, actor('sub-ca'), r.roleKey)
    expect(await outcome(updateRole(w.db.app, deps, w.db.customerId, actor('sub-ca'), r.roleKey, { labelEn: 'X' }))).toEqual(['not_open', 409])
  })
  it('adding a statute-bound right is statute_bound_refused, removing is fine; reach: a committee admin of another committee is unit_scope', async () => {
    const r = await create('sub-adm1', { capabilityKeys: ['gov.nonpublic.read', 'newsletter.manage'] })
    expect(await outcome(updateRole(w.db.app, deps, w.db.customerId, actor('sub-adm1'), r.roleKey, { capabilityKeys: ['gov.office.hold'] }))).toEqual(['statute_bound_refused', 422])
    expect(await outcome(updateRole(w.db.app, deps, w.db.customerId, actor('sub-adm2'), r.roleKey, { labelEn: 'Mine now' }))).toEqual(['unit_scope', 403])
    expect((await updateRole(w.db.app, deps, w.db.customerId, actor('sub-adm1'), r.roleKey, { capabilityKeys: ['gov.nonpublic.read'] })).capabilityKeys).toEqual(['gov.nonpublic.read'])
  })
  it('a committee admin adding fin.expense.approve or idt.retained.read is admin_reach; a council admin adding it succeeds', async () => {
    const r = await create('sub-adm1')
    for (const k of ['fin.expense.approve', 'idt.retained.read']) {
      expect(await outcome(updateRole(w.db.app, deps, w.db.customerId, actor('sub-adm1'), r.roleKey, { capabilityKeys: ['gov.nonpublic.read', k] })), k).toEqual(['admin_reach', 403])
    }
    expect((await updateRole(w.db.app, deps, w.db.customerId, actor('sub-ca'), r.roleKey, { capabilityKeys: ['gov.nonpublic.read', 'fin.expense.approve'] })).capabilityKeys).toContain('fin.expense.approve')
  })
  it('SELF GRANT through a bundle edit: a council admin holding a custom role adds a right to it -> self_grant; removing is allowed; another admin adding succeeds', async () => {
    const r = await create('sub-ca2', { capabilityKeys: ['gov.nonpublic.read', 'fin.ledger.read'] })
    await issueGrant(w.db.app, deps, w.db.customerId, granter('sub-ca2'), { bodyId: w.bodyA, subjectPersonId: w.persons.ca!, grantKind: 'role', key: r.roleKey, granterRole: 'council_admin', resource: { kind: 'org_unit', id: u1 } })
    const add = { capabilityKeys: ['gov.nonpublic.read', 'fin.ledger.read', 'fin.expense.approve'] }
    expect(await outcome(updateRole(w.db.app, deps, w.db.customerId, actor('sub-ca'), r.roleKey, add))).toEqual(['self_grant', 403])
    expect((await updateRole(w.db.app, deps, w.db.customerId, actor('sub-ca'), r.roleKey, { capabilityKeys: ['gov.nonpublic.read'] })).capabilityKeys).toEqual(['gov.nonpublic.read'])
    expect((await updateRole(w.db.app, deps, w.db.customerId, actor('sub-ca2'), r.roleKey, add)).capabilityKeys).toContain('fin.expense.approve')
  })
  it('SELF GRANT through an office: a council admin who holds the treasurer office (a live tenure) cannot add fin.expense.approve to that office bundle; another admin can', async () => {
    const bundle = await inCustomerTx(w.db.app, w.db.customerId, (tx) =>
      createRoleInTx(tx, deps, w.db.customerId, actor('sub-ca2'), { unitId: u1, labelDe: 'Schatz', labelEn: 'Treasurer', capabilityKeys: ['gov.nonpublic.read'] }, 'ofc'))
    const seat = await insertSeat(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: u1, title: 'Schatzmeister', conferredRoleKey: bundle.roleKey })
    await insertTenure(w.db.admin, w.db.customerId, { bodyId: w.bodyA, seatId: seat, personId: w.persons.ca!, startsOn: await dayOffset(w.db.admin, -2) })
    const add = { capabilityKeys: ['gov.nonpublic.read', 'fin.expense.approve'] }
    expect(await outcome(updateRole(w.db.app, deps, w.db.customerId, actor('sub-ca'), bundle.roleKey, add))).toEqual(['self_grant', 403])
    expect((await updateRole(w.db.app, deps, w.db.customerId, actor('sub-it'), bundle.roleKey, add)).capabilityKeys).toContain('fin.expense.approve')
  })
  it('the bundle of an office that starts tomorrow, or of a role granted from a later date, cannot be widened by the person who takes it up (scheduled and active grants alike)', async () => {
    const bundle = await inCustomerTx(w.db.app, w.db.customerId, (tx) =>
      createRoleInTx(tx, deps, w.db.customerId, actor('sub-ca2'), { unitId: u1, labelDe: 'Zukunft', labelEn: 'Future', capabilityKeys: ['gov.nonpublic.read'] }, 'ofc'))
    const seat = await insertSeat(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: u1, title: 'Zukunftsamt', conferredRoleKey: bundle.roleKey })
    const tenure = await insertTenure(w.db.admin, w.db.customerId, { bodyId: w.bodyA, seatId: seat, personId: w.persons.ca!, startsOn: await dayOffset(w.db.admin, 1) })
    expect((await w.db.admin`SELECT state FROM idt.authz_grant WHERE origin_tenure_id = ${tenure}::uuid`)[0]!.state).toBe('scheduled')
    const add = { capabilityKeys: ['gov.nonpublic.read', 'fin.expense.approve'] }
    expect(await outcome(updateRole(w.db.app, deps, w.db.customerId, actor('sub-ca'), bundle.roleKey, add))).toEqual(['self_grant', 403])
    expect((await updateRole(w.db.app, deps, w.db.customerId, actor('sub-ca2'), bundle.roleKey, add)).capabilityKeys).toContain('fin.expense.approve')

    const r = await create('sub-ca2', { capabilityKeys: ['gov.nonpublic.read'] })
    const later = new Date(Date.now() + 3 * 86_400_000).toISOString()
    const g = await issueGrant(w.db.app, deps, w.db.customerId, granter('sub-ca2'), { bodyId: w.bodyA, subjectPersonId: w.persons.ca!, grantKind: 'role', key: r.roleKey, granterRole: 'council_admin', resource: { kind: 'org_unit', id: u1 }, validFrom: later })
    expect(g.state).toBe('scheduled')
    expect(await outcome(updateRole(w.db.app, deps, w.db.customerId, actor('sub-ca'), r.roleKey, add))).toEqual(['self_grant', 403])
    expect((await updateRole(w.db.app, deps, w.db.customerId, actor('sub-ca'), r.roleKey, { capabilityKeys: [] })).capabilityKeys).toEqual([])
  })
  it('a tenure that is past its end no longer counts: the person may shape the bundle again', async () => {
    const bundle = await inCustomerTx(w.db.app, w.db.customerId, (tx) =>
      createRoleInTx(tx, deps, w.db.customerId, actor('sub-ca2'), { unitId: u1, labelDe: 'Vorbei', labelEn: 'Over', capabilityKeys: ['gov.nonpublic.read'] }, 'ofc'))
    const seat = await insertSeat(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: u1, title: 'Altes Amt', conferredRoleKey: bundle.roleKey })
    await insertTenure(w.db.admin, w.db.customerId, { bodyId: w.bodyA, seatId: seat, personId: w.persons.ca!, startsOn: await dayOffset(w.db.admin, -9), endedOn: await dayOffset(w.db.admin, -3) })
    expect((await updateRole(w.db.app, deps, w.db.customerId, actor('sub-ca'), bundle.roleKey, { capabilityKeys: ['gov.nonpublic.read', 'fin.expense.approve'] })).capabilityKeys).toContain('fin.expense.approve')
  })
  it('removing a privileged right from a role asks for the same fresh step-up as revoking a grant of that role; removing a plain right does not', async () => {
    const r = await create('sub-ca', { capabilityKeys: ['gov.nonpublic.read', 'newsletter.manage', 'idt.membership.manage'] })
    const stale = { auth_time: NOW() - 900 }
    const e = await refused(updateRole(w.db.app, deps, w.db.customerId, actor('sub-ca', stale), r.roleKey, { capabilityKeys: ['gov.nonpublic.read', 'newsletter.manage'] }))
    expect([e.code, e.status]).toEqual(['insufficient_user_authentication', 401])
    expect((await updateRole(w.db.app, deps, w.db.customerId, actor('sub-ca', stale), r.roleKey, { capabilityKeys: ['gov.nonpublic.read', 'idt.membership.manage'] })).capabilityKeys).toEqual(['gov.nonpublic.read', 'idt.membership.manage'])
    expect((await updateRole(w.db.app, deps, w.db.customerId, actor('sub-ca'), r.roleKey, { capabilityKeys: ['gov.nonpublic.read'] })).privileged).toBe(false)
  })
  it('a group names the role as what its ordinary members may do: it cannot become privileged (role_in_use), a non-privileged change is fine', async () => {
    const group = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'group', 'Garten')
    const r = await create('sub-ca', { unitId: group, capabilityKeys: ['brd.card.be_assigned'] })
    await w.db.admin`UPDATE idt.org_unit SET member_role_key = ${r.roleKey} WHERE org_unit_id = ${group}::uuid`
    expect(await outcome(updateRole(w.db.app, deps, w.db.customerId, actor('sub-ca'), r.roleKey, { capabilityKeys: ['brd.card.be_assigned', 'idt.membership.manage'] }))).toEqual(['role_in_use', 409])
    expect((await updateRole(w.db.app, deps, w.db.customerId, actor('sub-ca'), r.roleKey, { capabilityKeys: ['brd.card.be_assigned', 'brd.card.own'] })).privileged).toBe(false)
  })
})

describe('retireRole', () => {
  it('a retired role counts nothing from the next decision of the holder, the grant row is kept', async () => {
    const r = await create('sub-adm1', { capabilityKeys: ['elections.create'] })
    const g = await issueGrant(w.db.app, deps, w.db.customerId, granter('sub-adm1'), { bodyId: w.bodyA, subjectPersonId: w.persons.plain!, grantKind: 'role', key: r.roleKey, granterRole: 'body_admin', resource: { kind: 'org_unit', id: u1 } })
    expect(await may(w.persons.plain!, 'elections.create')).toBe(true)
    const done = await retireRole(w.db.app, deps, w.db.customerId, actor('sub-adm1'), r.roleKey)
    expect(done.state).toBe('retired')
    expect(await may(w.persons.plain!, 'elections.create')).toBe(false)
    expect((await w.db.admin`SELECT state FROM idt.authz_grant WHERE grant_id = ${g.grant_id}::uuid`)[0]!.state).toBe('active')
    expect(await outcome(retireRole(w.db.app, deps, w.db.customerId, actor('sub-adm1'), r.roleKey))).toEqual(['not_open', 409])
  })
  it('role_in_use covers a seat that confers it, with or without a live tenure, and a group that names it', async () => {
    const office = await inCustomerTx(w.db.app, w.db.customerId, (tx) =>
      createRoleInTx(tx, deps, w.db.customerId, actor('sub-ca'), { unitId: u1, labelDe: 'Amt', labelEn: 'Office', capabilityKeys: ['gov.nonpublic.read'] }, 'ofc'))
    const seat = await insertSeat(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: u1, title: 'Amt ohne Inhaber', conferredRoleKey: office.roleKey })
    // a seat with NO tenure at all still keeps the role in use
    expect(await outcome(retireRole(w.db.app, deps, w.db.customerId, actor('sub-ca'), office.roleKey))).toEqual(['role_in_use', 409])
    await insertTenure(w.db.admin, w.db.customerId, { bodyId: w.bodyA, seatId: seat, personId: w.persons.holder!, startsOn: await dayOffset(w.db.admin, -1) })
    expect(await outcome(retireRole(w.db.app, deps, w.db.customerId, actor('sub-ca'), office.roleKey))).toEqual(['role_in_use', 409])
    // the seat moves to another bundle: the old one is free
    const other = await inCustomerTx(w.db.app, w.db.customerId, (tx) =>
      createRoleInTx(tx, deps, w.db.customerId, actor('sub-ca'), { unitId: u1, labelDe: 'Amt2', labelEn: 'Office 2', capabilityKeys: ['gov.nonpublic.read'] }, 'ofc'))
    await w.db.admin`UPDATE idt.seat SET conferred_role_key = ${other.roleKey} WHERE seat_id = ${seat}::uuid`
    expect((await retireRole(w.db.app, deps, w.db.customerId, actor('sub-ca'), office.roleKey)).state).toBe('retired')

    const group = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'group', 'Werkstatt')
    const named = await create('sub-ca', { unitId: group, capabilityKeys: ['brd.card.be_assigned'] })
    await w.db.admin`UPDATE idt.org_unit SET member_role_key = ${named.roleKey} WHERE org_unit_id = ${group}::uuid`
    await insertMembership(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: group, personId: w.persons.plain!, kind: 'initiative_member', voting: false, validFrom: await dayOffset(w.db.admin, -1) })
    expect(await outcome(retireRole(w.db.app, deps, w.db.customerId, actor('sub-ca'), named.roleKey))).toEqual(['role_in_use', 409])
    await w.db.admin`UPDATE idt.org_unit SET member_role_key = NULL WHERE org_unit_id = ${group}::uuid`
    expect((await retireRole(w.db.app, deps, w.db.customerId, actor('sub-ca'), named.roleKey)).state).toBe('retired')
  })
  it('retiring a privileged role asks for the same fresh step-up as revoking a grant of it; a plain role retires without one', async () => {
    const stale = { auth_time: NOW() - 900 }
    const priv = await create('sub-ca', { capabilityKeys: ['idt.membership.manage'] })
    const e = await refused(retireRole(w.db.app, deps, w.db.customerId, actor('sub-ca', stale), priv.roleKey))
    expect([e.code, e.status]).toEqual(['insufficient_user_authentication', 401])
    expect((await w.db.admin`SELECT state FROM idt.role WHERE role_key = ${priv.roleKey}`)[0]!.state).toBe('active')
    expect((await retireRole(w.db.app, deps, w.db.customerId, actor('sub-ca'), priv.roleKey)).state).toBe('retired')
    const plain = await create('sub-ca', { capabilityKeys: ['gov.nonpublic.read'] })
    expect((await retireRole(w.db.app, deps, w.db.customerId, actor('sub-ca', stale), plain.roleKey)).state).toBe('retired')
  })
  it('reach: a committee admin of another committee is unit_scope, the admin of the owning committee retires', async () => {
    const r = await create('sub-adm1')
    expect(await outcome(retireRole(w.db.app, deps, w.db.customerId, actor('sub-adm2'), r.roleKey))).toEqual(['unit_scope', 403])
    expect((await retireRole(w.db.app, deps, w.db.customerId, actor('sub-adm1'), r.roleKey)).state).toBe('retired')
  })
})

describe('a customer-wide role: the reach of granting it (grants.ts, TRD-113)', () => {
  const stored = async (key: string) => (await w.db.admin`SELECT capability_keys, label_en, state, owner_org_unit_id, scope_level FROM idt.role WHERE role_key = ${key}`)[0]
  const wide = (sub: string) => createRole(w.db.app, deps, w.db.customerId, actor(sub), { labelDe: 'Weit', labelEn: 'Wide', capabilityKeys: ['content.view'] })
  it('an it_admin does not create, change or retire one (granter_role_mismatch), nothing written; a council admin does', async () => {
    const before = await roleCount()
    expect(await outcome(wide('sub-it'))).toEqual(['granter_role_mismatch', 403])
    expect(await roleCount()).toBe(before)
    const r = await wide('sub-ca')
    const row = await stored(r.roleKey)
    for (const change of [{ capabilityKeys: ['content.view', 'idt.person.manage'] }, { capabilityKeys: [] }, { labelEn: 'Mine' }]) {
      expect(await outcome(updateRole(w.db.app, deps, w.db.customerId, actor('sub-it'), r.roleKey, change))).toEqual(['granter_role_mismatch', 403])
    }
    expect(await outcome(retireRole(w.db.app, deps, w.db.customerId, actor('sub-it'), r.roleKey))).toEqual(['granter_role_mismatch', 403])
    expect(await stored(r.roleKey)).toEqual(row)
    const up = await updateRole(w.db.app, deps, w.db.customerId, actor('sub-ca'), r.roleKey, { labelEn: 'Renamed', capabilityKeys: ['gov.nonpublic.read'] })
    expect([up.labelEn, up.scopeLevel, up.ownerOrgUnitId]).toEqual(['Renamed', 'customer', null])
    expect((await retireRole(w.db.app, deps, w.db.customerId, actor('sub-ca'), r.roleKey)).state).toBe('retired')
  })
  it('an it_admin still creates, changes and retires a role a committee owns', async () => {
    const r = await create('sub-it')
    expect([r.ownerOrgUnitId, r.scopeLevel]).toEqual([u1, 'body'])
    expect((await updateRole(w.db.app, deps, w.db.customerId, actor('sub-it'), r.roleKey, { labelEn: 'By IT', capabilityKeys: ['brd.card.own'] })).labelEn).toBe('By IT')
    expect((await retireRole(w.db.app, deps, w.db.customerId, actor('sub-it'), r.roleKey)).state).toBe('retired')
  })
})

describe('retireRole and the state of the seat', () => {
  it('a retired seat without a live tenure no longer keeps its bundle in use; a retired seat that still has a live tenure does', async () => {
    const mk = () => inCustomerTx(w.db.app, w.db.customerId, (tx) => createRoleInTx(tx, deps, w.db.customerId, actor('sub-ca'), { unitId: u1, labelDe: 'B', labelEn: 'B', capabilityKeys: ['gov.nonpublic.read'] }, 'ofc'))
    const free = await mk()
    const seatFree = await insertSeat(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: u1, title: 'Frei', conferredRoleKey: free.roleKey })
    expect(await outcome(retireRole(w.db.app, deps, w.db.customerId, actor('sub-ca'), free.roleKey))).toEqual(['role_in_use', 409])
    await w.db.admin`UPDATE idt.seat SET state = 'retired', retired_at = now() WHERE seat_id = ${seatFree}::uuid`
    expect((await retireRole(w.db.app, deps, w.db.customerId, actor('sub-ca'), free.roleKey)).state).toBe('retired')

    const held = await mk()
    const seatHeld = await insertSeat(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: u1, title: 'Besetzt', conferredRoleKey: held.roleKey })
    await insertTenure(w.db.admin, w.db.customerId, { bodyId: w.bodyA, seatId: seatHeld, personId: w.persons.plain!, startsOn: await dayOffset(w.db.admin, -1) })
    await w.db.admin`UPDATE idt.seat SET state = 'retired', retired_at = now() WHERE seat_id = ${seatHeld}::uuid`
    expect(await outcome(retireRole(w.db.app, deps, w.db.customerId, actor('sub-ca'), held.roleKey))).toEqual(['role_in_use', 409])
  })
})
