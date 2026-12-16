// The roster port's read side over the kernel model (user management, U6), against a real Postgres.
//
// Part 1 runs against the integration database with the kernel chain applied (the integration connection is a
// superuser, so it proves the SQL, not Row Level Security). Part 2 runs against throwaway databases: one with no
// kernel model at all (a read must fail loudly, never answer an empty list), one as the NOBYPASSRLS app role
// that holds exactly the reader grants of U3.
// idt rows cannot be deleted: every row of part 1 carries a fresh random id, subject and title.
import { randomUUID } from 'node:crypto'
import { ensureKernelAppReader } from '@gremion/tenant-store/lifecycle'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getDb } from '../db'
import { requireTenant } from '../tenant/context'
import {
  kernelGetActiveAssignment,
  kernelGetRoleInUnit,
  kernelIsMemberOf,
  kernelIsVotingMember,
  kernelListActiveRoleNamesForUser,
  kernelListAllRoleNames,
  kernelListHistory,
  kernelListOrgUnitMembers,
  kernelListRoles,
  kernelMemberCounts,
  kernelOrgUnitIdsForUser,
  kernelOrgUnitIdsForUsers,
  kernelOrgUnitIdsWithOfficesForUser,
  kernelRosterFacts,
} from './read'
import { appUnitIdOf, personIdOf, subjectOf, unitIdFor } from './ids'
import { inKernel, seedBody, seedKernelBase, seedMembership, seedPerson, seedSeat, seedTenure, seedTenureNote, seedUnit } from './testing/idt-fixture'
import { applyKernelChain } from './testing/apply-kernel-chain'
import { createThrowawayDb, type ThrowawayDb } from './testing/throwaway-db'
import { KernelRosterUnavailableError } from './types'

const tag = randomUUID().slice(0, 8)
const title = (t: string) => `${t}-${tag}`

interface World {
  customerId: string
  bodyId: string
  A: { unitId: string; appUnitId: string }
  B: { unitId: string; appUnitId: string }
  C: { unitId: string; appUnitId: null }
  subj: Record<string, string>
  person: Record<string, string>
  seat: Record<string, { id: string; appSeatId: string | null }>
  tenure: Record<string, string>
}
let w: World

async function buildWorld(admin: ReturnType<typeof getDb>, customerId: string): Promise<World> {
  await seedKernelBase(admin, customerId)
  return inKernel(admin, customerId, async (tx) => {
    const bodyId = await seedBody(tx, customerId)
    const A = (await seedUnit(tx, customerId, bodyId)) as World['A']
    const B = (await seedUnit(tx, customerId, bodyId, { kind: 'group' })) as World['B']
    const C = (await seedUnit(tx, customerId, bodyId, { appUnitId: null })) as World['C']
    const people: Record<string, { personId: string; subject: string | null }> = {}
    for (const k of ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8', 'p9', 'p10', 'pB']) people[k] = await seedPerson(tx, customerId)
    people.erased = await seedPerson(tx, customerId, { erased: true })
    const m = (p: string, extra: Partial<Parameters<typeof seedMembership>[2]> = {}) => seedMembership(tx, customerId, { bodyId, unitId: A.unitId, personId: people[p]!.personId, ...extra })
    await m('p1') // elected, voting
    await m('p2', { kind: 'non_voting_helper' })
    await m('p3', { kind: 'initiative_lead', voting: true }) // the kernel kind the legacy model has no word for
    await m('p4', { validUntil: 'current_date', endedAt: "now() - interval '1 minute'" }) // ended at once: gone
    await m('p5', { validUntil: 'current_date' }) // a planned end today, ended_at NULL: live until the end of the day
    await m('p6', { validFrom: 'current_date + 1' }) // scheduled, not live yet
    await m('erased') // an erased person has no subject: cannot be listed
    await m('p7', { kind: 'elected_member', voting: true })
    await m('p7', { kind: 'initiative_member', voting: false }) // a second live kind of the same person in the same unit
    await seedMembership(tx, customerId, { bodyId, unitId: C.unitId, personId: people.p8!.personId }) // a unit with no legacy id
    // offices in A: Chair (legacy seat id, appointed by p9), Treasurer (a seat created after the cutover: no legacy id), Deputy (grace), Secretary (lapsed), Closed (ended at once)
    const seat: World['seat'] = {}
    const tenure: World['tenure'] = {}
    const mk = async (key: string, fill: string, withLegacyId: boolean, graceDays = 14) => {
      const appSeatId = withLegacyId ? randomUUID() : null
      seat[key] = { id: await seedSeat(tx, customerId, { bodyId, unitId: A.unitId, title: title(key), fillMode: fill, appSeatId, graceDays }), appSeatId }
    }
    await mk('Chair', 'direct_election', true)
    await mk('Treasurer', 'appointment', false)
    await mk('Deputy', 'appointment', true)
    await mk('Secretary', 'appointment', true)
    await mk('Closed', 'appointment', true)
    await mk('Past', 'appointment', true)
    tenure.chair = await seedTenure(tx, customerId, { bodyId, seatId: seat.Chair!.id, personId: people.p1!.personId, plannedEndOn: 'current_date + 30', createdBy: { kind: 'person', personId: people.p9!.personId } })
    tenure.treasurer = await seedTenure(tx, customerId, { bodyId, seatId: seat.Treasurer!.id, personId: people.p2!.personId })
    tenure.deputy = await seedTenure(tx, customerId, { bodyId, seatId: seat.Deputy!.id, personId: people.p3!.personId, plannedEndOn: 'current_date - 3' }) // grace_days 14: in grace
    tenure.secretary = await seedTenure(tx, customerId, { bodyId, seatId: seat.Secretary!.id, personId: people.p4!.personId, plannedEndOn: 'current_date - 20' }) // grace over: history
    tenure.closed = await seedTenure(tx, customerId, { bodyId, seatId: seat.Closed!.id, personId: people.p5!.personId, endedOn: 'current_date', endReason: 'removed', endedAt: "now() - interval '1 minute'" })
    // the recall is recognised by its note code, whatever kind of roster change carries it (parity.integration.test.ts records it as a `note`)
    await seedTenureNote(tx, customerId, { bodyId, tenureId: tenure.closed!, note: 'recalled', kind: 'office_end' })
    tenure.past = await seedTenure(tx, customerId, { bodyId, seatId: seat.Past!.id, personId: people.erased!.personId, startsOn: 'current_date - 200', endedOn: 'current_date - 100', endReason: 'term_end' })
    // an office held in B with no membership there
    const bSeat = await seedSeat(tx, customerId, { bodyId, unitId: B.unitId, title: title('BSeat') })
    seat.BSeat = { id: bSeat, appSeatId: null }
    await seedTenure(tx, customerId, { bodyId, seatId: bSeat, personId: people.pB!.personId })
    return {
      customerId, bodyId, A, B, C,
      subj: Object.fromEntries(Object.entries(people).map(([k, v]) => [k, v.subject ?? ''])),
      person: Object.fromEntries(Object.entries(people).map(([k, v]) => [k, v.personId])),
      seat, tenure,
    }
  })
}

beforeAll(async () => {
  const db = getDb()
  await applyKernelChain(db)
  w = await buildWorld(db, requireTenant().id)
}, 120_000)

const sortStr = (xs: readonly string[]) => [...xs].sort()

describe('members (kernel mode reads)', () => {
  it('lists the live members of a unit once each, as legacy rows with legacy ids', async () => {
    const rows = await kernelListOrgUnitMembers(w.A.appUnitId)
    expect(sortStr(rows.map((r) => r.user_keycloak_id))).toEqual(sortStr([w.subj.p1!, w.subj.p2!, w.subj.p3!, w.subj.p5!, w.subj.p7!]))
    for (const r of rows) {
      expect(r.org_unit_id).toBe(w.A.appUnitId) // the legacy id, never the idt unit id
      expect(r.org_unit_id).not.toBe(w.A.unitId)
    }
    const by = (s: string) => rows.find((r) => r.user_keycloak_id === s)!
    expect(by(w.subj.p1!)).toMatchObject({ membership_type: 'elected', voting: true })
    expect(by(w.subj.p2!)).toMatchObject({ membership_type: 'unelected', voting: false })
    expect(by(w.subj.p3!)).toMatchObject({ membership_type: 'unelected', voting: true }) // initiative_lead does not make the read fail
    expect(rows.filter((r) => r.user_keycloak_id === w.subj.p7).length).toBe(1)
    expect(by(w.subj.p7!).voting).toBe(true) // the voting one of the two rows wins
    expect(by(w.subj.p1!).term_start).toBeInstanceOf(Date)
    expect(by(w.subj.p1!).term_end).toBeNull()
    expect(by(w.subj.p5!).term_end).toBeInstanceOf(Date) // a planned end today is still listed
  })

  it('an ended membership is not listed, a scheduled one is not listed, an erased person is not listed', async () => {
    const subjects = (await kernelListOrgUnitMembers(w.A.appUnitId)).map((r) => r.user_keycloak_id)
    expect(subjects).not.toContain(w.subj.p4) // ended at once
    expect(subjects).not.toContain(w.subj.p6) // starts tomorrow
    expect(subjects).not.toContain('')
  })

  it('a unit with no legacy id is skipped, not thrown; a unit the model does not know answers []', async () => {
    expect(await kernelListOrgUnitMembers(randomUUID())).toEqual([])
    expect(await kernelOrgUnitIdsForUser(w.subj.p8!)).toEqual([]) // p8 sits only in the unit with no legacy id
    expect(await kernelIsMemberOf(randomUUID(), w.subj.p1!)).toBe(false)
  })

  it('isMemberOf, getOrgUnitIdsForUser(s): live memberships only; a subject with no person row answers []', async () => {
    expect(await kernelIsMemberOf(w.A.appUnitId, w.subj.p1!)).toBe(true)
    expect(await kernelIsMemberOf(w.A.appUnitId, w.subj.p4!)).toBe(false)
    expect(await kernelOrgUnitIdsForUser(w.subj.p1!)).toEqual([w.A.appUnitId])
    expect(await kernelOrgUnitIdsForUser('no-such-subject')).toEqual([])
    const map = await kernelOrgUnitIdsForUsers([w.subj.p1!, w.subj.p4!, 'no-such-subject'])
    expect([...map.keys()].sort()).toEqual(sortStr([w.subj.p1!, w.subj.p4!, 'no-such-subject']))
    expect(map.get(w.subj.p1!)).toEqual([w.A.appUnitId])
    expect(map.get(w.subj.p4!)).toEqual([])
    expect(map.get('no-such-subject')).toEqual([])
    expect((await kernelOrgUnitIdsForUsers([])).size).toBe(0)
  })

  it('counts persons, not rows: a person with two live kinds counts once; ended and scheduled rows do not count', async () => {
    const counts = await kernelMemberCounts()
    expect(counts.get(w.A.appUnitId)).toBe(5)
    expect(counts.has(w.C.unitId)).toBe(false)
    expect([...counts.keys()]).not.toContain(w.A.unitId)
  })

  it('getOrgUnitIdsWithOfficesForUser: the units of the memberships plus the units where an office is held', async () => {
    expect(await kernelOrgUnitIdsWithOfficesForUser(w.subj.pB!)).toEqual([w.B.appUnitId]) // an office and no membership
    expect(await kernelOrgUnitIdsForUser(w.subj.pB!)).toEqual([])
    expect(sortStr(await kernelOrgUnitIdsWithOfficesForUser(w.subj.p1!))).toEqual([w.A.appUnitId])
    expect(await kernelOrgUnitIdsWithOfficesForUser('no-such-subject')).toEqual([])
  })
})

describe('offices (kernel mode reads)', () => {
  it('listRoles: the offices of a unit by legacy role id, the office created after the cutover by its seat id', async () => {
    const roles = await kernelListRoles(w.A.appUnitId)
    const names = roles.map((r) => r.name)
    expect(names).toEqual([...names].sort())
    expect(sortStr(names)).toEqual(sortStr(['Chair', 'Treasurer', 'Deputy', 'Secretary', 'Closed', 'Past'].map(title)))
    const chair = roles.find((r) => r.name === title('Chair'))!
    expect(chair).toMatchObject({ id: w.seat.Chair!.appSeatId, org_unit_id: w.A.appUnitId, election_method: 'helios', is_elected: true, grace_period_days: 14 })
    const treasurer = roles.find((r) => r.name === title('Treasurer'))!
    expect(treasurer).toMatchObject({ id: w.seat.Treasurer!.id, election_method: 'manual', is_elected: false })
    expect(await kernelListRoles(randomUUID())).toEqual([])
  })

  it('getRoleInUnit resolves a role id as the legacy seat id, else the seat id, and only inside its own unit', async () => {
    expect((await kernelGetRoleInUnit(w.A.appUnitId, w.seat.Chair!.appSeatId!))?.name).toBe(title('Chair'))
    expect((await kernelGetRoleInUnit(w.A.appUnitId, w.seat.Treasurer!.id))?.name).toBe(title('Treasurer'))
    expect(await kernelGetRoleInUnit(w.B.appUnitId, w.seat.Chair!.appSeatId!)).toBeNull()
    expect(await kernelGetRoleInUnit(w.A.appUnitId, randomUUID())).toBeNull()
  })

  it('getActiveAssignment: the live holder, in grace while the planned end has passed and the grace period runs', async () => {
    const chair = (await kernelGetActiveAssignment(w.seat.Chair!.appSeatId!))!
    expect(chair).toMatchObject({ role_id: w.seat.Chair!.appSeatId, user_keycloak_id: w.subj.p1, status: 'active', assigned_by_keycloak_id: w.subj.p9 })
    expect(chair.start_date).toBeInstanceOf(Date)
    expect(chair.end_date).toBeInstanceOf(Date)
    expect((await kernelGetActiveAssignment(w.seat.Treasurer!.id))).toMatchObject({ role_id: w.seat.Treasurer!.id, user_keycloak_id: w.subj.p2, status: 'active', assigned_by_keycloak_id: 'system', end_date: null })
    expect(await kernelGetActiveAssignment(w.seat.Deputy!.appSeatId!)).toMatchObject({ user_keycloak_id: w.subj.p3, status: 'grace' })
  })

  it('getActiveAssignment: a lapsed grace period, an office ended at once and an unknown role answer null', async () => {
    expect(await kernelGetActiveAssignment(w.seat.Secretary!.appSeatId!)).toBeNull()
    expect(await kernelGetActiveAssignment(w.seat.Closed!.appSeatId!)).toBeNull()
    expect(await kernelGetActiveAssignment(randomUUID())).toBeNull()
  })

  it('listHistory: lapsed and ended offices, newest first, a recall kept, an erased holder as null; live offices are not in it', async () => {
    const h = await kernelListHistory(w.A.appUnitId)
    const byRole = (seatKey: string) => h.find((r) => r.role_id === (w.seat[seatKey]!.appSeatId ?? w.seat[seatKey]!.id))
    expect(byRole('Secretary')).toMatchObject({ user_keycloak_id: w.subj.p4, ended_reason: 'expired' })
    expect(byRole('Closed')).toMatchObject({ user_keycloak_id: w.subj.p5, ended_reason: 'recalled' }) // removed + a recall note
    expect(byRole('Past')).toMatchObject({ user_keycloak_id: null, ended_reason: 'expired' }) // erased holder
    expect(byRole('Chair')).toBeUndefined()
    expect(byRole('Deputy')).toBeUndefined()
    expect(byRole('Treasurer')).toBeUndefined()
    expect(h.length).toBe(3)
    const when = h.map((r) => r.created_at.getTime())
    expect(when).toEqual([...when].sort((a, b) => b - a))
    expect(h[0]!.start_date).toBeInstanceOf(Date)
    expect(h[0]!.end_date).toBeInstanceOf(Date)
    expect(await kernelListHistory(randomUUID())).toEqual([])
  })

  it('role names: the live offices of a person (grace included), and every office name that exists', async () => {
    expect(await kernelListActiveRoleNamesForUser(w.subj.p1!)).toEqual([title('Chair')])
    expect(await kernelListActiveRoleNamesForUser(w.subj.p3!)).toEqual([title('Deputy')]) // in grace
    expect(await kernelListActiveRoleNamesForUser(w.subj.p4!)).toEqual([]) // lapsed
    expect(await kernelListActiveRoleNamesForUser(w.subj.p5!)).toEqual([]) // ended at once
    expect(await kernelListActiveRoleNamesForUser('no-such-subject')).toEqual([])
    const all = await kernelListAllRoleNames()
    for (const k of ['Chair', 'Treasurer', 'Deputy', 'Secretary', 'Closed', 'Past', 'BSeat']) expect(all).toContain(title(k))
    expect(new Set(all).size).toBe(all.length)
  })
})

describe('roster facts', () => {
  it('everything one call needs: voting, non-voting, members with their end, holders with grace and end dates', async () => {
    const f = await kernelRosterFacts(w.A.appUnitId)
    expect(sortStr(f.voting)).toEqual(sortStr([w.subj.p1!, w.subj.p3!, w.subj.p5!, w.subj.p7!]))
    expect(f.nonVoting).toEqual([w.subj.p2])
    expect(sortStr(f.members.map((m) => m.userId))).toEqual(sortStr([w.subj.p1!, w.subj.p2!, w.subj.p3!, w.subj.p5!, w.subj.p7!]))
    const today = (await getDb()<{ d: string }[]>`SELECT to_char(current_date, 'YYYY-MM-DD') AS d`)[0]!.d
    expect(f.members.find((m) => m.userId === w.subj.p1)!.validUntil).toBeNull()
    expect(f.members.find((m) => m.userId === w.subj.p5)!.validUntil).toBe(today)
    const holder = (key: string) => f.holders.find((h) => h.seatId === (w.seat[key]!.appSeatId ?? w.seat[key]!.id))
    expect(holder('Chair')).toMatchObject({ userId: w.subj.p1, inGrace: false, endedOn: null })
    expect(holder('Chair')!.plannedEndOn).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(holder('Deputy')).toMatchObject({ userId: w.subj.p3, inGrace: true })
    expect(holder('Secretary')).toBeUndefined()
    expect(holder('Closed')).toBeUndefined()
    expect(await kernelRosterFacts(randomUUID())).toEqual({ voting: [], nonVoting: [], members: [], holders: [] })
  })

  it('"at" now answers what the default answers (the inlined rule agrees with idt.is_live); an earlier moment sees nobody placed yet', async () => {
    const f = await kernelRosterFacts(w.A.appUnitId)
    expect(await kernelRosterFacts(w.A.appUnitId, new Date())).toEqual(f)
    const earlier = await kernelRosterFacts(w.A.appUnitId, new Date(Date.now() - 400 * 86_400_000))
    expect(earlier).toEqual({ voting: [], nonVoting: [], members: [], holders: [] })
  })

  it('isVotingMember', async () => {
    expect(await kernelIsVotingMember(w.A.appUnitId, w.subj.p1!)).toBe(true)
    expect(await kernelIsVotingMember(w.A.appUnitId, w.subj.p2!)).toBe(false)
    expect(await kernelIsVotingMember(w.A.appUnitId, w.subj.p4!)).toBe(false)
    expect(await kernelIsVotingMember(w.A.appUnitId, 'no-such-subject')).toBe(false)
    expect(await kernelIsVotingMember(w.A.appUnitId, w.subj.p1!, new Date(Date.now() - 400 * 86_400_000))).toBe(false)
  })
})

describe('id helpers', () => {
  it('map legacy ids and subjects to the kernel model and back', async () => {
    expect(await unitIdFor(w.A.appUnitId)).toEqual({ bodyId: w.bodyId, orgUnitId: w.A.unitId })
    expect(await unitIdFor(randomUUID())).toBeNull()
    expect(await appUnitIdOf(w.A.unitId)).toBe(w.A.appUnitId)
    expect(await appUnitIdOf(w.C.unitId)).toBeNull() // no legacy id
    expect(await appUnitIdOf(randomUUID())).toBeNull()
    expect(await personIdOf(w.subj.p1!)).toBe(w.person.p1)
    expect(await personIdOf('no-such-subject')).toBeNull()
    expect(await subjectOf(w.person.p1!)).toBe(w.subj.p1)
    expect(await subjectOf(w.person.erased!)).toBeNull()
    expect(await subjectOf(randomUUID())).toBeNull()
  })
})

describe('without a kernel model, and as the app role', () => {
  let bare: ThrowawayDb
  let granted: ThrowawayDb
  const customer = '0192f3e0-1a2b-7c3d-8e4f-0123456789a1'
  const other = '0192f3e0-1a2b-7c3d-8e4f-0123456789b2'
  let g: World
  beforeAll(async () => {
    bare = await createThrowawayDb('u6_bare', process.env.DATABASE_URL ?? '')
    granted = await createThrowawayDb('u6_rls', process.env.DATABASE_URL ?? '')
    await applyKernelChain(granted.owner)
    await ensureKernelAppReader(granted.owner, granted.dbName, granted.appRole)
    g = await buildWorld(granted.owner, customer)
  }, 120_000)
  afterAll(async () => {
    await bare?.drop()
    await granted?.drop()
  }, 60_000)

  it('a customer without the kernel model fails loudly in every read, never answers an empty list', async () => {
    const o = { db: bare.owner as never, customerId: customer }
    const calls: [string, () => Promise<unknown>][] = [
      ['listOrgUnitMembers', () => kernelListOrgUnitMembers(randomUUID(), o)],
      ['isMemberOf', () => kernelIsMemberOf(randomUUID(), 's', o)],
      ['getOrgUnitIdsForUser', () => kernelOrgUnitIdsForUser('s', o)],
      ['getOrgUnitIdsForUsers', () => kernelOrgUnitIdsForUsers(['s'], o)],
      ['getOrgUnitIdsWithOfficesForUser', () => kernelOrgUnitIdsWithOfficesForUser('s', o)],
      ['getMemberCounts', () => kernelMemberCounts(o)],
      ['listRoles', () => kernelListRoles(randomUUID(), o)],
      ['getActiveAssignment', () => kernelGetActiveAssignment(randomUUID(), o)],
      ['getRoleInUnit', () => kernelGetRoleInUnit(randomUUID(), randomUUID(), o)],
      ['listAllRoleNames', () => kernelListAllRoleNames(o)],
      ['listActiveRoleNamesForUser', () => kernelListActiveRoleNamesForUser('s', o)],
      ['listHistory', () => kernelListHistory(randomUUID(), o)],
      ['getRosterFacts', () => kernelRosterFacts(randomUUID(), undefined, o)],
      ['isVotingMember', () => kernelIsVotingMember(randomUUID(), 's', undefined, o)],
    ]
    for (const [name, call] of calls) {
      await expect(call(), name).rejects.toBeInstanceOf(KernelRosterUnavailableError)
    }
  })

  it('a read error that is not a missing model is rethrown as it is', async () => {
    await expect(kernelListOrgUnitMembers('not-a-uuid', { db: granted.app as never, customerId: customer })).rejects.not.toBeInstanceOf(KernelRosterUnavailableError)
  })

  it('as the NOBYPASSRLS app role with exactly the reader grants: the customer sees its roster, another customer sees nothing', async () => {
    const mine = { db: granted.app as never, customerId: customer }
    expect((await kernelListOrgUnitMembers(g.A.appUnitId, mine)).length).toBe(5)
    expect((await kernelListRoles(g.A.appUnitId, mine)).length).toBe(6)
    expect((await kernelListHistory(g.A.appUnitId, mine)).length).toBe(3)
    expect((await kernelRosterFacts(g.A.appUnitId, undefined, mine)).holders.length).toBe(3)
    expect(await kernelMemberCounts(mine)).toEqual(new Map([[g.A.appUnitId, 5]]))
    const theirs = { db: granted.app as never, customerId: other }
    expect(await kernelListOrgUnitMembers(g.A.appUnitId, theirs)).toEqual([])
    expect(await kernelListRoles(g.A.appUnitId, theirs)).toEqual([])
    expect((await kernelMemberCounts(theirs)).size).toBe(0)
  })
})
