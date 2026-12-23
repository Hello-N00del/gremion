// U6 (Review Focus 1, cutover fidelity): the roster port answers the same in app mode and in kernel mode.
//
// ONE fixture is written twice: into the legacy tables (app mode) and into the kernel model (kernel mode, by SQL
// in the test: the real backfill is U7's). Every read function of the port is then called in both modes and the
// answers are compared. The fixture is built so that a function that ignores the `roster.source` flag cannot pass:
// each family has a row only the legacy tables hold (visible in app mode only) and a row only the kernel model
// holds (visible in kernel mode only).
//
// NAMED DIFFERENCES, left out of the comparison on purpose (they are the cutover's documented losses):
//   * the row `id` of a member and of an assignment (the kernel model has no legacy row id: membership_id and
//     tenure_id take its place); the ids that identify a UNIT or an OFFICE are compared, and are legacy ids;
//   * `term_start` of a member whose legacy term_start is NULL (the backfill opens it at joined_at), and
//     `term_start` / `term_end` of the members whose legacy term dates the backfill keeps only as notes (a past
//     term_end, a future term_start): legacy reads ignored both, the backfilled rows are open, both modes list them;
//   * the election method `poll` (folded into direct_election by the backfill) is not in the fixture;
//   * a history row a live row supersedes (the backfill parks it: code backfill_superseded, note superseded_record_parked)
//     is listed by the legacy history and by no dated read of the kernel model (its own case below).
// The grace derivation and its lapse (grace is never written by the legacy code) are kernel-mode assertions below.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { getDb } from '../db'
import { buildOrgTree, getMemberCounts, getOrgUnitIdsForUser, getOrgUnitIdsForUsers, getOrgUnitIdsWithOfficesForUser, isMemberOf, listOrgUnitMembers } from '../governance/org-units-db'
import { getActiveAssignment, getRoleInUnit, listActiveRoleNamesForUser, listAllRoleNames, listHistory, listRoles } from '../governance/governance-db'
import { resetRolloutCacheForTest, setRollout } from '../rollout'
import { requireTenant } from '../tenant/context'
import { officeRoleKeyOf, planHistoryTenure } from './mapping'
import { RECALLED_BASIS_NOTE, getRosterFacts, isVotingMember } from './read'
import { systemWriter, type KernelTx } from './system-writer'
import { applyKernelChain } from './testing/apply-kernel-chain'
import { inKernel, seedBody, seedKernelBase, seedMembership, seedPerson, seedSeat, seedTenure, seedTenureNote, seedUnit } from './testing/idt-fixture'

const MARK = 'u6-parity'
const tag = randomUUID().slice(0, 8)
const name = (n: string) => `${n}-${tag}`

const J = { a: '2025-03-01 09:00:00+00', b: '2025-03-02 09:00:00+00', c: '2025-03-03 09:00:00+00', d: '2025-03-04 09:00:00+00', e: '2025-03-05 09:00:00+00', f: '2025-03-06 09:00:00+00', io: '2025-03-07 09:00:00+00', lo: '2025-03-08 09:00:00+00' }
const ASSIGNED = '2025-04-01 09:00:00+00'

interface Fx {
  X: string
  Y: string
  sub: Record<string, string>
  R: { chair: string; treasurer: string; vacant: string; legacyOnly: string }
  kernelOnlySeat: string
  election: string
}
let fx: Fx

async function setMode(mode: 'app' | 'kernel') {
  const sql = getDb()
  if (mode === 'kernel') await setRollout('roster.source', 'kernel', 'u6-parity-test')
  else await sql`DELETE FROM rollout_flag`
  resetRolloutCacheForTest()
}
/** Runs `fn` in both modes and returns both answers. */
async function both<T>(fn: () => Promise<T>): Promise<{ app: T; kernel: T }> {
  await setMode('app')
  const app = await fn()
  await setMode('kernel')
  const kernel = await fn()
  return { app, kernel }
}

beforeAll(async () => {
  const sql = getDb()
  await setMode('app')
  await applyKernelChain(sql)
  const customerId = requireTenant().id
  await seedKernelBase(sql, customerId)
  // the subjects are minted by the kernel seed and reused in the legacy rows
  const k = await inKernel(sql, customerId, async (tx) => {
    const bodyId = await seedBody(tx, customerId)
    const X = await seedUnit(tx, customerId, bodyId, { kind: 'committee' })
    const Y = await seedUnit(tx, customerId, bodyId, { kind: 'group' })
    const people: Record<string, { personId: string; subject: string | null }> = {}
    for (const p of ['a', 'b', 'c', 'd', 'e', 'f', 'io', 'lo', 'h', 'i', 'j', 'k', 'l', 'oo']) people[p] = await seedPerson(tx, customerId)
    const sub = Object.fromEntries(Object.entries(people).map(([n, v]) => [n, v.subject!])) as Record<string, string>
    // members: the legacy default row 'unelected' + voting maps to initiative_member (d); the rows e and f are open
    const m = (p: string, o: Partial<Parameters<typeof seedMembership>[2]>) =>
      seedMembership(tx, customerId, { bodyId, unitId: X.unitId, personId: people[p]!.personId, createdAt: `'${J[p as keyof typeof J]}'`, ...o })
    await m('a', { kind: 'elected_member', validFrom: 'current_date - 30' })
    await m('b', { kind: 'non_voting_helper', validFrom: 'current_date - 20' })
    await m('c', { kind: 'employee', validFrom: 'current_date - 10' })
    await m('d', { kind: 'initiative_member', voting: true, validFrom: 'current_date - 5' })
    await m('e', { kind: 'elected_member', validFrom: 'current_date - 100' })
    await m('f', { kind: 'elected_member', validFrom: 'current_date' })
    await m('io', { kind: 'elected_member', validFrom: 'current_date - 3' }) // the kernel model only
    await seedMembership(tx, customerId, { bodyId, unitId: Y.unitId, personId: people.a!.personId, kind: 'elected_member', validFrom: 'current_date - 30' })
    // offices
    const election = randomUUID()
    const chair = randomUUID()
    const treasurer = randomUUID()
    const vacant = randomUUID()
    const legacyOnly = randomUUID()
    const sChair = await seedSeat(tx, customerId, { bodyId, unitId: X.unitId, title: name('Chair'), fillMode: 'direct_election', appSeatId: chair, graceDays: 30 })
    const sTreasurer = await seedSeat(tx, customerId, { bodyId, unitId: X.unitId, title: name('Treasurer'), fillMode: 'appointment', appSeatId: treasurer })
    const sVacant = await seedSeat(tx, customerId, { bodyId, unitId: X.unitId, title: name('Vacant'), fillMode: 'appointment', appSeatId: vacant })
    const kernelOnlySeat = await seedSeat(tx, customerId, { bodyId, unitId: X.unitId, title: name('KernelOnly'), fillMode: 'appointment', appSeatId: null })
    const sY = await seedSeat(tx, customerId, { bodyId, unitId: Y.unitId, title: name('YOffice'), fillMode: 'appointment', appSeatId: randomUUID() })
    const by = { kind: 'person', personId: people.h!.personId } as const
    const base = { bodyId, createdBy: by, createdAt: `'${ASSIGNED}'` }
    const chairTenure = await seedTenure(tx, customerId, { ...base, seatId: sChair, personId: people.a!.personId, startsOn: 'current_date - 60', plannedEndOn: 'current_date + 100', source: 'election' })
    await tx`UPDATE idt.tenure SET mandate_beschluss_ref = ${election} WHERE tenure_id = ${chairTenure}`
    await seedTenure(tx, customerId, { ...base, seatId: sTreasurer, personId: people.c!.personId, startsOn: 'current_date - 30', plannedEndOn: 'current_date + 60' })
    await seedTenure(tx, customerId, { ...base, seatId: sY, personId: people.oo!.personId, startsOn: 'current_date - 1', plannedEndOn: 'current_date + 1' })
    await seedTenure(tx, customerId, { ...base, seatId: kernelOnlySeat, personId: people.io!.personId, startsOn: 'current_date - 10' }) // held, kernel model only
    // history: expired, resigned, removed, recalled (a roster_change note)
    const h = (seatId: string, p: string, start: string, end: string, reason: string) =>
      seedTenure(tx, customerId, { ...base, seatId, personId: people[p]!.personId, startsOn: start, endedOn: end, endReason: reason })
    await h(sChair, 'i', 'current_date - 400', 'current_date - 200', 'term_end')
    await h(sTreasurer, 'j', 'current_date - 300', 'current_date - 150', 'resigned')
    await h(sVacant, 'k', 'current_date - 300', 'current_date - 120', 'removed')
    const recalled = await h(sVacant, 'l', 'current_date - 119', 'current_date - 100', 'removed')
    await seedTenureNote(tx, customerId, { bodyId, tenureId: recalled, note: 'recalled' })
    await h(kernelOnlySeat, 'oo', 'current_date - 50', 'current_date - 40', 'removed') // history, kernel model only
    return { X: X.appUnitId!, Y: Y.appUnitId!, sub, R: { chair, treasurer, vacant, legacyOnly }, kernelOnlySeat, election }
  })
  fx = k
  // the legacy tables, in app mode (the freeze is inert)
  await sql`INSERT INTO org_units (id, name, kind, description) VALUES (${fx.X}, ${name('X')}, 'committee', ${MARK}), (${fx.Y}, ${name('Y')}, 'group', ${MARK})`
  const mem = (p: string, type: string, voting: boolean, termStart: string | null, termEnd: string | null) =>
    sql.unsafe(
      `INSERT INTO org_unit_members (org_unit_id, user_keycloak_id, membership_type, voting, term_start, term_end, joined_at) VALUES ($1, $2, $3, $4, ${termStart ?? 'NULL'}, ${termEnd ?? 'NULL'}, '${J[p as keyof typeof J]}')`,
      [fx.X, fx.sub[p]!, type, voting],
    )
  await mem('a', 'elected', true, 'current_date - 30', null)
  await mem('b', 'unelected', false, 'current_date - 20', null)
  await mem('c', 'employee', true, 'current_date - 10', null)
  await mem('d', 'unelected', true, 'current_date - 5', null)
  await mem('e', 'elected', true, 'current_date - 100', 'current_date - 10') // a past term_end: legacy reads ignore it
  await mem('f', 'elected', true, 'current_date + 10', null) // a future term_start: legacy reads ignore it
  await mem('lo', 'elected', true, null, null) // legacy only, and a NULL term_start
  await sql`INSERT INTO org_unit_members (org_unit_id, user_keycloak_id, membership_type, voting, term_start, joined_at) VALUES (${fx.Y}, ${fx.sub.a!}, 'elected', true, current_date - 30, now())`
  const role = (id: string, n: string, method: string, elected: boolean, grace: number) =>
    sql`INSERT INTO committee_roles (id, org_unit_id, name, election_method, is_elected, grace_period_days) VALUES (${id}, ${fx.X}, ${name(n)}, ${method}, ${elected}, ${grace})`
  await role(fx.R.chair, 'Chair', 'helios', true, 30)
  await role(fx.R.treasurer, 'Treasurer', 'manual', false, 14)
  await role(fx.R.vacant, 'Vacant', 'manual', false, 14)
  await role(fx.R.legacyOnly, 'LegacyOnly', 'manual', false, 14) // legacy only
  const asg = (roleId: string, p: string, start: string, end: string, helios: string | null) =>
    sql.unsafe(`INSERT INTO role_assignments (role_id, user_keycloak_id, start_date, end_date, assigned_by_keycloak_id, helios_election_id, created_at) VALUES ($1, $2, ${start}, ${end}, $3, $4, '${ASSIGNED}')`, [roleId, fx.sub[p]!, fx.sub.h!, helios])
  await asg(fx.R.chair, 'a', 'current_date - 60', 'current_date + 100', fx.election)
  await asg(fx.R.treasurer, 'c', 'current_date - 30', 'current_date + 60', null)
  await asg(fx.R.legacyOnly, 'lo', 'current_date - 30', 'current_date + 60', null)
  const hist = (roleId: string, p: string, start: string, end: string, reason: string) =>
    sql.unsafe(`INSERT INTO role_assignment_history (role_id, user_keycloak_id, start_date, end_date, ended_reason, created_at) VALUES ($1, $2, ${start}, ${end}, $3, (${end})::timestamptz)`, [roleId, fx.sub[p]!, reason])
  await hist(fx.R.chair, 'i', 'current_date - 400', 'current_date - 200', 'expired')
  await hist(fx.R.treasurer, 'j', 'current_date - 300', 'current_date - 150', 'resigned')
  await hist(fx.R.vacant, 'k', 'current_date - 300', 'current_date - 120', 'removed')
  await hist(fx.R.vacant, 'l', 'current_date - 119', 'current_date - 100', 'recalled')
  await hist(fx.R.legacyOnly, 'lo', 'current_date - 90', 'current_date - 80', 'expired') // legacy only
  // the office of Y (held by `oo`, no membership there): a legacy role + assignment of its own
  const yRole = randomUUID()
  await sql`INSERT INTO committee_roles (id, org_unit_id, name, election_method, is_elected, grace_period_days) VALUES (${yRole}, ${fx.Y}, ${name('YOffice')}, 'manual', false, 14)`
  await sql`INSERT INTO role_assignments (role_id, user_keycloak_id, start_date, end_date, assigned_by_keycloak_id, created_at) VALUES (${yRole}, ${fx.sub.oo!}, current_date - 1, current_date + 1, ${fx.sub.h!}, ${ASSIGNED})`
}, 120_000)

beforeEach(async () => {
  await setMode('app')
})
afterAll(async () => {
  const sql = getDb()
  await sql`DELETE FROM rollout_flag`
  resetRolloutCacheForTest()
  await sql`DELETE FROM org_units WHERE description = ${MARK}` // members, roles, assignments and history go with them by cascade
})

const bySubject = <T extends { user_keycloak_id: string | null }>(rows: readonly T[]) => [...rows].sort((p, q) => String(p.user_keycloak_id).localeCompare(String(q.user_keycloak_id)))
const cmp = (p: unknown, q: unknown) => JSON.stringify(p).localeCompare(JSON.stringify(q))
const sortStr = (xs: readonly string[]) => [...xs].sort(cmp)

describe('members: app mode and kernel mode answer the same', () => {
  it('listOrgUnitMembers: same rows, same legacy unit id, same type and voting flag, same joined_at (term dates and row ids are named differences)', async () => {
    const { app, kernel } = await both(() => listOrgUnitMembers(fx.X))
    const strip = (rows: readonly (typeof app)[number][]) =>
      bySubject(rows)
        .filter((r) => ![fx.sub.lo, fx.sub.io].includes(r.user_keycloak_id))
        .map(({ id: _id, term_start, term_end, ...r }) => ({ ...r, ...(['e', 'f'].some((k) => fx.sub[k] === r.user_keycloak_id) ? {} : { term_start, term_end }) }))
    expect(strip(kernel)).toEqual(strip(app))
    // the legacy default row ('unelected', voting) keeps its voting flag in kernel mode; both modes list the past-term_end and future-term_start rows
    for (const rows of [app, kernel]) {
      expect(rows.find((r) => r.user_keycloak_id === fx.sub.d)).toMatchObject({ membership_type: 'unelected', voting: true })
      expect(rows.map((r) => r.user_keycloak_id)).toEqual(expect.arrayContaining([fx.sub.e, fx.sub.f]))
      for (const r of rows) expect(r.org_unit_id).toBe(fx.X)
    }
  })

  it('listOrgUnitMembers follows the flag: a row only the legacy tables hold shows in app mode only, a row only the kernel model holds in kernel mode only', async () => {
    const { app, kernel } = await both(() => listOrgUnitMembers(fx.X))
    expect(app.map((r) => r.user_keycloak_id)).toContain(fx.sub.lo)
    expect(app.map((r) => r.user_keycloak_id)).not.toContain(fx.sub.io)
    expect(kernel.map((r) => r.user_keycloak_id)).toContain(fx.sub.io)
    expect(kernel.map((r) => r.user_keycloak_id)).not.toContain(fx.sub.lo)
  })

  it('isMemberOf, getOrgUnitIdsForUser(s), getOrgUnitIdsWithOfficesForUser, getMemberCounts, buildOrgTree', async () => {
    const m = await both(() => isMemberOf(fx.X, fx.sub.a!))
    expect(m.app).toBe(true)
    expect(m.kernel).toBe(true)
    const lo = await both(() => isMemberOf(fx.X, fx.sub.lo!))
    expect(lo).toEqual({ app: true, kernel: false })
    const io = await both(() => isMemberOf(fx.X, fx.sub.io!))
    expect(io).toEqual({ app: false, kernel: true })

    const u = await both(async () => sortStr(await getOrgUnitIdsForUser(fx.sub.a!)))
    expect(u.kernel).toEqual(u.app)
    expect(u.kernel).toEqual(sortStr([fx.X, fx.Y]))
    const us = await both(async () => {
      const map = await getOrgUnitIdsForUsers([fx.sub.a!, fx.sub.b!, fx.sub.oo!, 'no-such-subject'])
      return [...map.entries()].map(([k, v]) => [k, sortStr(v)]).sort(cmp)
    })
    expect(us.kernel).toEqual(us.app)
    expect(us.kernel.length).toBe(4)
    const o = await both(async () => ({ oo: sortStr(await getOrgUnitIdsWithOfficesForUser(fx.sub.oo!)), ooPlain: await getOrgUnitIdsForUser(fx.sub.oo!), a: sortStr(await getOrgUnitIdsWithOfficesForUser(fx.sub.a!)) }))
    expect(o.kernel).toEqual(o.app)
    expect(o.kernel).toEqual({ oo: [fx.Y], ooPlain: [], a: sortStr([fx.X, fx.Y]) })

    const c = await both(async () => {
      const counts = await getMemberCounts()
      return { X: counts.get(fx.X), Y: counts.get(fx.Y) }
    })
    expect(c.app).toEqual({ X: 7, Y: 1 }) // a b c d e f + the legacy-only member
    expect(c.kernel).toEqual({ X: 7, Y: 1 }) // a b c d e f + the kernel-only member
    const tree = await both(async () => {
      const nodes = await buildOrgTree()
      const flat = (ns: typeof nodes): typeof nodes => ns.flatMap((n) => [n, ...flat(n.children)])
      return flat(nodes)
        .filter((n) => [fx.X, fx.Y].includes(n.ou.id))
        .map((n) => [n.ou.id, n.member_count] as const)
        .sort(cmp)
    })
    expect(tree.kernel).toEqual(tree.app)
    expect(tree.kernel).toEqual([[fx.X, 7], [fx.Y, 1]].sort(cmp))
  })

  it('getRosterFacts and isVotingMember: both modes answer', async () => {
    const f = await both(() => getRosterFacts(fx.X))
    const strip = (x: Awaited<ReturnType<typeof getRosterFacts>>) => ({
      voting: x.voting.filter((s) => ![fx.sub.lo, fx.sub.io].includes(s)).sort(cmp),
      nonVoting: x.nonVoting.filter((s) => ![fx.sub.lo, fx.sub.io].includes(s)).sort(cmp),
      members: x.members.filter((s) => ![fx.sub.lo, fx.sub.io].includes(s.userId)).map((mm) => mm.userId).sort(cmp),
      holders: x.holders
        .filter((hh) => ![fx.R.legacyOnly, fx.kernelOnlySeat].includes(hh.seatId))
        .map((hh) => ({ ...hh, endedOn: null }))
        .sort((p, q) => p.seatId.localeCompare(q.seatId)),
    })
    expect(strip(f.kernel)).toEqual(strip(f.app))
    expect(f.app.voting).toContain(fx.sub.lo)
    expect(f.kernel.voting).toContain(fx.sub.io)
    expect(f.kernel.holders.map((hh) => hh.userId)).toContain(fx.sub.io)
    expect(f.app.holders.map((hh) => hh.userId)).toContain(fx.sub.lo)
    expect(f.app.holders.map((hh) => hh.userId)).not.toContain(fx.sub.io)
    expect(f.kernel.holders.map((hh) => hh.userId)).not.toContain(fx.sub.lo)
    const v = await both(async () => [await isVotingMember(fx.X, fx.sub.a!), await isVotingMember(fx.X, fx.sub.b!), await isVotingMember(fx.X, fx.sub.lo!), await isVotingMember(fx.X, fx.sub.io!)])
    expect(v.app).toEqual([true, false, true, false])
    expect(v.kernel).toEqual([true, false, false, true])
  })
})

describe('offices: app mode and kernel mode answer the same', () => {
  it('listRoles and getRoleInUnit return the legacy role ids; an office created after the cutover is listed by its seat id in kernel mode only', async () => {
    const { app, kernel } = await both(() => listRoles(fx.X))
    const keep = (rows: readonly (typeof app)[number][]) => rows.filter((r) => ![name('LegacyOnly'), name('KernelOnly')].includes(r.name))
    expect(keep(kernel)).toEqual(keep(app))
    expect(keep(kernel).map((r) => r.id).sort(cmp)).toEqual(sortStr([fx.R.chair, fx.R.treasurer, fx.R.vacant]))
    expect(app.map((r) => r.name)).toContain(name('LegacyOnly'))
    expect(kernel.map((r) => r.name)).not.toContain(name('LegacyOnly'))
    expect(kernel.map((r) => r.name)).toContain(name('KernelOnly'))
    expect(app.map((r) => r.name)).not.toContain(name('KernelOnly'))
    const r = await both(() => getRoleInUnit(fx.X, fx.R.chair))
    expect(r.kernel).toEqual(r.app)
    expect(r.kernel?.id).toBe(fx.R.chair)
    expect((await both(() => getRoleInUnit(fx.Y, fx.R.chair))).kernel).toBeNull()
    const lo = await both(() => getRoleInUnit(fx.X, fx.R.legacyOnly))
    expect(lo.app).not.toBeNull()
    expect(lo.kernel).toBeNull()
  })

  it('getActiveAssignment: same holder, dates, status, assigner and election id (the row id is a named difference)', async () => {
    for (const roleId of [fx.R.chair, fx.R.treasurer]) {
      const { app, kernel } = await both(() => getActiveAssignment(roleId))
      const strip = (a: typeof app) => (a === null ? null : { ...a, id: undefined })
      expect(strip(kernel)).toEqual(strip(app))
      expect(app?.status).toBe('active')
    }
    const chair = (await both(() => getActiveAssignment(fx.R.chair))).kernel!
    expect(chair).toMatchObject({ role_id: fx.R.chair, user_keycloak_id: fx.sub.a, assigned_by_keycloak_id: fx.sub.h, helios_election_id: fx.election })
    expect((await both(() => getActiveAssignment(fx.R.vacant))).kernel).toBeNull()
    const lo = await both(() => getActiveAssignment(fx.R.legacyOnly))
    expect(lo.app).not.toBeNull()
    expect(lo.kernel).toBeNull()
    const ko = await both(() => getActiveAssignment(fx.kernelOnlySeat))
    expect(ko.kernel?.user_keycloak_id).toBe(fx.sub.io)
    expect(ko.app).toBeNull()
  })

  it('listHistory: same rows and reasons (expired, resigned, removed, recalled), newest first; each mode has its own extra row', async () => {
    const { app, kernel } = await both(() => listHistory(fx.X))
    const strip = (rows: readonly (typeof app)[number][]) => rows.filter((r) => ![fx.sub.lo, fx.sub.oo].includes(r.user_keycloak_id ?? '')).map(({ id: _id, ...r }) => r)
    expect(strip(kernel)).toEqual(strip(app))
    expect(strip(kernel).map((r) => r.ended_reason)).toEqual(['recalled', 'removed', 'resigned', 'expired'])
    expect(app.map((r) => r.user_keycloak_id)).toContain(fx.sub.lo)
    expect(kernel.map((r) => r.user_keycloak_id)).toContain(fx.sub.oo)
  })

  it('listActiveRoleNamesForUser and listAllRoleNames', async () => {
    const n = await both(async () => ({
      a: await listActiveRoleNamesForUser(fx.sub.a!),
      c: await listActiveRoleNamesForUser(fx.sub.c!),
      i: await listActiveRoleNamesForUser(fx.sub.i!),
      lo: await listActiveRoleNamesForUser(fx.sub.lo!),
      io: await listActiveRoleNamesForUser(fx.sub.io!),
      all: (await listAllRoleNames()).filter((x) => x.endsWith(`-${tag}`)).sort(cmp),
    }))
    expect(n.app).toEqual({ a: [name('Chair')], c: [name('Treasurer')], i: [], lo: [name('LegacyOnly')], io: [], all: sortStr(['Chair', 'Treasurer', 'Vacant', 'LegacyOnly', 'YOffice'].map(name)) })
    expect(n.kernel).toEqual({ a: [name('Chair')], c: [name('Treasurer')], i: [], lo: [], io: [name('KernelOnly')], all: sortStr(['Chair', 'Treasurer', 'Vacant', 'KernelOnly', 'YOffice'].map(name)) })
  })
})

describe('kernel mode only: the grace derivation (the legacy code never wrote grace or expired)', () => {
  it('planned end 3 days ago with 14 grace days is held and reads grace; 20 days ago is lapsed: not returned, present in history', async () => {
    const sql = getDb()
    const customerId = requireTenant().id
    const grace = await inKernel(sql, customerId, async (tx) => {
      const [u] = await tx<{ body_id: string; org_unit_id: string }[]>`SELECT body_id, org_unit_id FROM idt.org_unit WHERE app_unit_id = ${fx.X}`
      const person = await seedPerson(tx, customerId)
      const mk = async (title: string, plannedEnd: string) => {
        const appSeatId = randomUUID()
        const seat = await seedSeat(tx, customerId, { bodyId: u!.body_id, unitId: u!.org_unit_id, title, appSeatId, graceDays: 14 })
        await seedTenure(tx, customerId, { bodyId: u!.body_id, seatId: seat, personId: person.personId, plannedEndOn: plannedEnd })
        return appSeatId
      }
      return { inGrace: await mk(name('InGrace'), 'current_date - 3'), lapsed: await mk(name('Lapsed'), 'current_date - 20'), subject: person.subject! }
    })
    await setMode('kernel')
    expect(await getActiveAssignment(grace.inGrace)).toMatchObject({ status: 'grace', user_keycloak_id: grace.subject })
    expect(await getActiveAssignment(grace.lapsed)).toBeNull()
    expect(await listActiveRoleNamesForUser(grace.subject)).toEqual([name('InGrace')])
    const history = await listHistory(fx.X)
    expect(history.find((x) => x.role_id === grace.lapsed)).toMatchObject({ user_keycloak_id: grace.subject, ended_reason: 'expired' })
    expect(history.find((x) => x.role_id === grace.inGrace)).toBeUndefined()
    const facts = await getRosterFacts(fx.X)
    expect(facts.holders.find((x) => x.seatId === grace.inGrace)).toMatchObject({ inGrace: true })
    expect(facts.holders.find((x) => x.seatId === grace.lapsed)).toBeUndefined()
  })
})

describe('a recalled or replaced holder whose planned end lies in the FUTURE (the backfill closes the tenure at the archive day)', () => {
  // The legacy history row of a recall carries the PLANNED end of the mandate (end_date, ahead) and the instant it was archived (created_at,
  // before it). The kernel row is written by the backfill's own mapping (planHistoryTenure) through the system writer, never by hand: a hand-written
  // row would only assert itself.
  it('reads as no holder in both modes, keeps no live office grant, and the history shows the archive instant; the end date of the row is a named difference', async () => {
    const sql = getDb()
    const customerId = requireTenant().id
    const appUnit = randomUUID()
    const appSeat = randomUUID()
    const k = await inKernel(sql, customerId, async (tx) => {
      const bodyId = await seedBody(tx, customerId)
      const unit = await seedUnit(tx, customerId, bodyId, { kind: 'committee', appUnitId: appUnit })
      return { bodyId, unitId: unit.unitId, person: await seedPerson(tx, customerId) }
    })
    await sql`INSERT INTO org_units (id, name, kind, description) VALUES (${appUnit}, ${name('Z')}, 'committee', ${MARK})`
    await sql`INSERT INTO committee_roles (id, org_unit_id, name, election_method, is_elected, grace_period_days) VALUES (${appSeat}, ${appUnit}, ${name('ZOffice')}, 'manual', false, 14)`
    const rows = (await sql.unsafe(
      `INSERT INTO role_assignment_history (role_id, user_keycloak_id, start_date, end_date, ended_reason, created_at)
       VALUES ($1, $2, current_date - 60, current_date + 200, 'recalled', now() - interval '5 days')
       RETURNING id::text AS id, role_id::text AS role_id, user_keycloak_id, to_char(start_date, 'YYYY-MM-DD') AS start_date, to_char(end_date, 'YYYY-MM-DD') AS end_date,
                 ended_reason, created_at::text AS created_at, to_char(created_at, 'YYYY-MM-DD') AS created_on`,
      [appSeat, k.person.subject],
    )) as unknown as Parameters<typeof planHistoryTenure>[0][]
    const plan = planHistoryTenure(rows[0]!)
    expect(plan).toMatchObject({ cutShort: true, endedAt: 'archive', recalled: true })
    const tenureId = await inKernel(sql, customerId, async (tx) => {
      const w = systemWriter(tx as unknown as KernelTx)
      const seat = await w.upsertSeat({ appSeatId: appSeat, bodyId: k.bodyId, unitId: k.unitId, title: name('ZOffice'), fillMode: 'appointment', graceDays: 14, roleKey: officeRoleKeyOf(appSeat) })
      const t = await w.startTenure({ bodyId: k.bodyId, seatId: seat.seatId, personId: k.person.personId, startsOn: plan.startsOn, plannedEndOn: plan.plannedEndOn, endedOn: plan.endedOn, endReason: plan.endReason, endedAt: plan.endedAt, archivedAt: plan.archivedAt, createdAt: plan.createdAt, source: plan.source })
      await w.recordChange({ bodyId: k.bodyId, unitId: k.unitId, kind: 'office_end', personId: k.person.personId, tenureId: t.tenureId, note: RECALLED_BASIS_NOTE })
      return t.tenureId
    })
    const subject = k.person.subject!

    // nobody holds the office, in either mode
    const active = await both(() => getActiveAssignment(appSeat))
    expect(active).toEqual({ app: null, kernel: null })
    const facts = await both(async () => (await getRosterFacts(appUnit)).holders.filter((x) => x.userId === subject))
    expect(facts).toEqual({ app: [], kernel: [] })
    const names = await both(() => listActiveRoleNamesForUser(subject))
    expect(names).toEqual({ app: [], kernel: [] })
    const offices = await both(() => getOrgUnitIdsWithOfficesForUser(subject))
    expect(offices).toEqual({ app: [], kernel: [] })
    // and no live office grant survives in the kernel model
    const grants = await inKernel(sql, customerId, async (tx) => (await tx`SELECT count(*)::int AS n FROM idt.authz_grant WHERE origin_tenure_id = ${tenureId} AND state IN ('active', 'scheduled')`) as unknown as { n: number }[])
    expect(grants[0]!.n).toBe(0)

    // the history shows the row in both modes with the same instant it was archived at
    const h = await both(async () => (await listHistory(appUnit)).find((x) => x.user_keycloak_id === subject))
    expect(h.app).toMatchObject({ role_id: appSeat, ended_reason: 'recalled' })
    expect(h.kernel).toMatchObject({ role_id: appSeat, ended_reason: 'recalled' })
    expect(new Date(h.kernel!.created_at).getTime()).toBe(new Date(h.app!.created_at).getTime())
    // NAMED DIFFERENCE: legacy end_date is the planned end (ahead); the kernel row ended on the archive day
    expect(new Date(h.app!.end_date).getTime()).toBeGreaterThan(Date.now())
    expect(new Date(h.kernel!.end_date).getTime()).toBeLessThan(Date.now())
  })
})

describe('a history record a live row supersedes (the backfill parks it)', () => {
  // The same office from the same day, given to another person: the live row holds the days. The kernel rows are written by the backfill's own
  // mapping and the system writer, never by hand.
  it('the holder reads the same in both modes; the parked record carries no right and only the legacy history lists it', async () => {
    const sql = getDb()
    const customerId = requireTenant().id
    const appUnit = randomUUID()
    const appSeat = randomUUID()
    const k = await inKernel(sql, customerId, async (tx) => {
      const bodyId = await seedBody(tx, customerId)
      const unit = await seedUnit(tx, customerId, bodyId, { kind: 'committee', appUnitId: appUnit })
      return { bodyId, unitId: unit.unitId, held: await seedPerson(tx, customerId), gone: await seedPerson(tx, customerId) }
    })
    await sql`INSERT INTO org_units (id, name, kind, description) VALUES (${appUnit}, ${name('P')}, 'committee', ${MARK})`
    await sql`INSERT INTO committee_roles (id, org_unit_id, name, election_method, is_elected, grace_period_days) VALUES (${appSeat}, ${appUnit}, ${name('POffice')}, 'manual', false, 14)`
    await sql.unsafe(`INSERT INTO role_assignments (role_id, user_keycloak_id, start_date, end_date, assigned_by_keycloak_id, created_at) VALUES ($1, $2, current_date - 30, current_date + 300, $2, now())`, [appSeat, k.held.subject])
    const rows = (await sql.unsafe(
      `INSERT INTO role_assignment_history (role_id, user_keycloak_id, start_date, end_date, ended_reason, created_at)
       VALUES ($1, $2, current_date - 30, current_date + 100, 'removed', now())
       RETURNING id::text AS id, role_id::text AS role_id, user_keycloak_id, to_char(start_date, 'YYYY-MM-DD') AS start_date, to_char(end_date, 'YYYY-MM-DD') AS end_date,
                 ended_reason, created_at::text AS created_at, to_char(created_at, 'YYYY-MM-DD') AS created_on`,
      [appSeat, k.gone.subject],
    )) as unknown as Parameters<typeof planHistoryTenure>[0][]
    const plan = planHistoryTenure(rows[0]!)
    const parkedId = await inKernel(sql, customerId, async (tx) => {
      const w = systemWriter(tx as unknown as KernelTx)
      const seat = await w.upsertSeat({ appSeatId: appSeat, bodyId: k.bodyId, unitId: k.unitId, title: name('POffice'), fillMode: 'appointment', graceDays: 14, roleKey: officeRoleKeyOf(appSeat) })
      const held = await w.startTenure({ bodyId: k.bodyId, seatId: seat.seatId, personId: k.held.personId, startsOn: plan.startsOn, plannedEndOn: null })
      expect(held.created).toBe(true)
      const parked = await w.parkSupersededTenure({
        record: rows[0]!.id, bodyId: k.bodyId, seatId: seat.seatId, personId: k.gone.personId, startsOn: plan.startsOn, plannedEndOn: plan.plannedEndOn, endedOn: plan.endedOn,
        endReason: plan.endReason, archivedAt: plan.archivedAt, createdAt: plan.createdAt, source: plan.source, legacyRows: new Set([`${k.held.personId}|${plan.startsOn}`]), erased: false,
      })
      return parked.tenureId
    })
    const held = k.held.subject!
    const gone = k.gone.subject!

    const active = await both(async () => (await getActiveAssignment(appSeat))?.user_keycloak_id)
    expect(active).toEqual({ app: held, kernel: held })
    const holders = await both(async () => (await getRosterFacts(appUnit)).holders.map((x) => x.userId))
    expect(holders).toEqual({ app: [held], kernel: [held] })
    const names = await both(() => listActiveRoleNamesForUser(gone))
    expect(names).toEqual({ app: [], kernel: [] })

    // NAMED DIFFERENCE: the legacy history lists the superseded record, no dated read of the kernel model shows the parked row
    const history = await both(async () => (await listHistory(appUnit)).map((x) => x.user_keycloak_id))
    expect(history).toEqual({ app: [gone], kernel: [] })

    const marks = await inKernel(sql, customerId, async (tx) => (await tx`
      SELECT t.warning_codes AS codes, c.basis_note AS note,
             (SELECT count(*)::int FROM idt.authz_grant g WHERE g.origin_tenure_id = t.tenure_id AND g.state IN ('active', 'scheduled')) AS grants
        FROM idt.tenure t JOIN idt.roster_change c ON c.tenure_id = t.tenure_id
       WHERE t.tenure_id = ${parkedId}`) as unknown as { codes: string[]; note: string; grants: number }[])
    expect(marks).toEqual([{ codes: ['backfill_superseded'], note: 'superseded_record_parked', grants: 0 }])
  })
})
