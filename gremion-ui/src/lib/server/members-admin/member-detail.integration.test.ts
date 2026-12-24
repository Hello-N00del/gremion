// What the member slide-over reads (user management): a person's memberships, terms of office and individual rights, each only where the reader
// administers, and nothing at all while the roster is kept in the app or for a reader who administers nowhere.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resetRolloutCacheForTest, setRollout } from '$lib/server/rollout'
import { kernelWrite, systemWriter } from '$lib/server/roster/system-writer'
import { memberAdminData, type PersonDetail } from './terms'
import { startRightsWorld, type Person, type RightsWorld, type Unit } from './testing/world'

let w: RightsWorld
let council: Person
let u1: Unit
let u2: Unit
let admin1: Person
let nobody: Person
let target: Person

const read = (actor: Person, handle: string | null = target.handle) => w.as(actor.sub, () => memberAdminData({ id: actor.sub }, () => handle))
const detailFor = async (actor: Person, handle = target.handle): Promise<PersonDetail> => {
  const data = await read(actor, handle)
  if (!('memberDetail' in data) || !data.memberDetail) throw new Error('no detail')
  return data.memberDetail
}

async function directRight(p: Person, unit: Unit, key: string, by: Person | null): Promise<void> {
  await kernelWrite(async (tx) => {
    await tx`
      INSERT INTO idt.authz_grant (grant_id, customer_id, body_id, subject_person_id, grant_kind, capability_key, resource_kind, resource_id, valid_from, granter_kind, granted_by, source, state, created_by_kind, updated_by_kind)
      VALUES (uuidv7(), idt.current_customer_id(), ${unit.bodyId}, ${p.personId}, 'capability', ${key}, 'org_unit', ${unit.unitId}, now(), ${by ? 'person' : 'system'}, ${by ? by.personId : null}, ${by ? 'customer_admin' : 'migration'}, 'active', 'system', 'system')`
  })
}

beforeEach(async () => {
  w = await startRightsWorld()
  council = await w.person({ role: 'council_admin' })
  u1 = await w.unit()
  u2 = await w.unit()
  admin1 = await w.person()
  await w.bodyAdmin(admin1, u1)
  nobody = await w.person()
  target = await w.person()
}, 120_000)
afterEach(async () => {
  await w?.close()
})

describe('memberAdminData', () => {
  it('while the roster is kept in the app: nothing, not even a flag', async () => {
    await setRollout('roster.source', 'app', 'test')
    resetRolloutCacheForTest()
    expect(await read(council)).toEqual({})
  })

  it('a reader who administers nowhere learns nothing beyond the roster source', async () => {
    await w.member(target, u1)
    expect(await read(nobody)).toEqual({ roster: 'kernel' })
  })

  it('memberships with their vote, terms of office with their state, and individual rights with who gave them', async () => {
    const m1 = await w.member(target, u1, { voting: true })
    const running = await w.office(u1, { holder: target, title: 'Vorsitz' })
    await directRight(target, u1, 'idt.audit.read', council)
    const d = await detailFor(council)
    expect(d.handle).toBe(target.handle)
    expect(d.memberships).toEqual([{ id: m1, unitId: u1.appUnitId, unitName: 'U', voting: true, canManage: true }])
    expect(d.tenures).toHaveLength(1)
    expect(d.tenures[0]).toMatchObject({ id: running.tenureId, unitId: u1.appUnitId, office: 'Vorsitz', startsOn: '2025-01-01', plannedEndOn: null, endedOn: null, graceDays: 14, live: true, closed: false, canEnd: true })
    expect(d.grants).toHaveLength(1)
    expect(d.grants[0]).toMatchObject({ key: 'idt.audit.read', unitId: u1.appUnitId, unitName: 'U', grantedBy: 'Test Person', grantedBySystem: false, canRevoke: true })
    expect(d.grants[0]!.labelDe.length).toBeGreaterThan(3)
    // the rights that follow from the membership and the office are not listed as individual rights
    expect(d.grants.map((g) => g.key)).toEqual(['idt.audit.read'])
    expect(d.admins).toEqual([])
  })

  it('an IT admin is offered what the IT admin role covers: committee roles, not the roles of the whole organisation', async () => {
    const it_ = await w.person({ role: 'it_admin' })
    await w.bodyAdmin(target, u1)
    const other = await w.person({ role: 'council_admin' })
    const roles = (d: PersonDetail) => d.admins.map((g) => [g.key, g.canRevoke])
    expect((await detailFor(it_)).appoint.council).toBe(false)
    expect(roles(await detailFor(it_))).toEqual([['body_admin', true]])
    expect(roles(await detailFor(it_, other.handle))).toEqual([['council_admin', false]])
    expect((await detailFor(it_)).appoint.units.map((x) => x.id)).toContain(u2.appUnitId)
    expect((await detailFor(it_)).appoint.units.map((x) => x.id)).not.toContain(u1.appUnitId)
    expect(roles(await detailFor(council, other.handle))).toEqual([['council_admin', true]])
    expect((await detailFor(council)).appoint.council).toBe(true)
  })

  it('a committee admin keeps taking back what was given in their own committee', async () => {
    await directRight(target, u1, 'idt.audit.read', null)
    await w.bodyAdmin(target, u1)
    const d = await detailFor(admin1)
    expect(d.grants.map((g) => [g.key, g.canRevoke])).toEqual([['idt.audit.read', true]])
    expect(d.admins.map((g) => [g.key, g.canRevoke])).toEqual([['body_admin', true]])
  })

  it('offers no change of the reader’s own vote', async () => {
    await w.member(council, u1, { voting: true })
    const own = (await detailFor(council, council.handle)).memberships
    expect(own.map((x) => [x.canManage, x.ownVote])).toEqual([[false, true]])
  })

  it('a committee admin reads their own committee only, and may appoint there only', async () => {
    await w.member(target, u1)
    await w.member(target, u2)
    await w.office(u2, { holder: target })
    await directRight(target, u2, 'idt.audit.read', null)
    await w.bodyAdmin(target, u2)
    const d = await detailFor(admin1)
    expect(d.memberships.map((x) => x.unitId)).toEqual([u1.appUnitId])
    expect(d.tenures).toEqual([])
    expect(d.grants).toEqual([])
    expect(d.admins).toEqual([])
    expect(d.appoint.council).toBe(false)
    expect(d.appoint.units.map((x) => x.id)).toEqual([u1.appUnitId])
  })

  it('a council admin sees the admin roles and may appoint; a committee already administered is not offered again', async () => {
    await w.bodyAdmin(target, u2)
    const d = await detailFor(council)
    expect(d.admins).toHaveLength(1)
    expect(d.admins[0]).toMatchObject({ key: 'body_admin', unitId: u2.appUnitId, grantedBy: null, grantedBySystem: true, canRevoke: true })
    expect(d.appoint.council).toBe(true)
    expect(d.appoint.units.map((x) => x.id)).toContain(u1.appUnitId)
    expect(d.appoint.units.map((x) => x.id)).not.toContain(u2.appUnitId)
  })

  it('nobody appoints themselves, so the own view offers no appointment', async () => {
    const d = await detailFor(council, council.handle)
    expect(d.appoint).toEqual({ council: false, units: [] })
  })

  it('a granter whose name is gone is a marker, never an id', async () => {
    const granter = await w.person()
    await directRight(target, u1, 'idt.audit.read', granter)
    await kernelWrite((tx) => systemWriter(tx).erasePerson(granter.personId))
    const d = await detailFor(council)
    expect(d.grants[0]!.grantedBy).toBe('[gelöschtes Mitglied]')
    expect(JSON.stringify(d.grants)).not.toContain(granter.personId)
  })

  it('a person the model does not hold has no detail, and no handle asks for none', async () => {
    expect(await read(council, 'nobody-by-this-name')).toMatchObject({ roster: 'kernel', memberAdmin: true, memberDetail: null })
    expect(await read(council, null)).toMatchObject({ roster: 'kernel', memberAdmin: true, memberDetail: null })
  })

  it('a term withdrawn before it began and one that ended are closed', async () => {
    const o = await w.office(u1, { holder: target })
    await kernelWrite((tx) => systemWriter(tx).endTenure(o.tenureId!, { now: true, reason: 'removed' }))
    const d = await detailFor(council)
    expect(d.tenures[0]).toMatchObject({ closed: true, live: false, canEnd: false })
  })

  it('only a term that is held or still to come can be ended: a lapsed one is not offered', async () => {
    const held = await w.office(u1, { holder: target, title: 'Vorsitz' })
    const lapsed = await w.office(u1, { holder: target, title: 'Kasse' })
    const later = await w.office(u1, { title: 'Protokoll' })
    const upcoming = await kernelWrite(async (tx) => {
      await tx`UPDATE idt.tenure SET planned_end_on = current_date - 30 WHERE tenure_id = ${lapsed.tenureId!}::uuid`
      return systemWriter(tx).startTenure({ bodyId: u1.bodyId, seatId: later.seatId, personId: target.personId, startsOn: '2999-01-01', plannedEndOn: null, source: 'appointment', electionRef: null })
    })
    const d = await detailFor(council)
    const byId = new Map(d.tenures.map((t) => [t.id, t]))
    expect(byId.get(held.tenureId!)).toMatchObject({ live: true, canEnd: true })
    expect(byId.get(lapsed.tenureId!)).toMatchObject({ live: false, closed: false, canEnd: false })
    expect(byId.get(upcoming.tenureId)).toMatchObject({ live: false, closed: false, canEnd: true })
  })
})
