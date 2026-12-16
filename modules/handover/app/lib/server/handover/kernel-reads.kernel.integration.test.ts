// User management, U12a (Review Focus 1, cutover fidelity): the handover module answers the same in app mode and in kernel mode.
//
// ONE fixture is written twice: into the legacy tables (app mode) and into the kernel model (kernel mode, by SQL in the test:
// the real backfill is U7's). The turnover proposals are then computed in both modes over the REAL roster port and compared;
// so are the office lookups of a track binding and the people a signatory is picked from. Needs a real Postgres (the
// integration suite's DATABASE_URL), like the roster port's own parity test.
//
// NAMED DIFFERENCES, left out of the parity set on purpose and each asserted on its own below:
//   * a successor that starts later than the day after the end that was set is not found in kernel mode, and neither is the
//     incoming person of a late handover (an office that ended by date): the proposal then names none;
//   * the legacy term dates of a membership are not applied by the backfill: a legacy member term end is a kernel membership
//     end only when the kernel model holds one (a unit-bound track proposes only from a membership end the model holds).
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDb } from '$lib/server/db'
import { resetRolloutCacheForTest, setRollout } from '$lib/server/rollout'
import { requireTenant } from '$lib/server/tenant/context'
import { applyKernelChain } from '$lib/server/roster/testing/apply-kernel-chain'
import { inKernel, seedBody, seedKernelBase, seedMembership, seedPerson, seedSeat, seedTenure, seedTenureNote, seedUnit } from '$lib/server/roster/testing/idt-fixture'
import type { EventSummary } from './backend/events-client'
import type { TrackView } from './backend/tracks-client'
import { knownPeople, kernelReads } from './kernel-reads'
import { createProposer, type Proposal } from './proposal'
import { kernelRoleUnits } from './tracks-service'
import { pickerOptions, toTrackCards } from './track-screens'

vi.mock('$lib/server/identity/display-names', () => ({ getDisplayNameResolver: () => ({ resolveMany: async (ids: readonly string[]) => new Map(ids.map((id) => [id, id])) }) }))

const MARK = 'u12a-parity'
const tag = randomUUID().slice(0, 8)
const name = (n: string) => `${n}-${tag}`
const DAY = 86_400_000
const now = new Date()
const dayOf = (offset: number): string => new Date(now.getTime() + offset * DAY).toISOString().slice(0, 10)
const sqlDay = (offset: number): string => `current_date ${offset < 0 ? '-' : '+'} ${Math.abs(offset)}`

interface Fx {
  unit: string
  sub: Record<string, string>
  role: Record<string, string>
  kernelOnlySeatId: string
}
let fx: Fx

async function setMode(mode: 'app' | 'kernel'): Promise<void> {
  if (mode === 'kernel') await setRollout('roster.source', 'kernel', 'u12a-test')
  else await getDb()`DELETE FROM rollout_flag`
  resetRolloutCacheForTest()
}

const track = (roleIds: string[], unitIds: string[]): TrackView =>
  ({
    id: '0192f0c4-0000-7000-8000-0000000000a1',
    name: 'Track',
    archivedAt: null,
    proposalWindowDays: 60,
    bindings: [
      ...roleIds.map((roleId, i) => ({ id: `b-r${i}`, kind: 'role', roleId, orgUnitId: null, resolvedOrgUnitId: fx.unit })),
      ...unitIds.map((orgUnitId, i) => ({ id: `b-u${i}`, kind: 'org_unit', roleId: null, orgUnitId, resolvedOrgUnitId: null })),
    ],
    modules: [],
  }) as unknown as TrackView

async function proposals(roleIds: string[], unitIds: string[] = [], events: EventSummary[] = []): Promise<Proposal[]> {
  const proposer = createProposer({
    tracks: { list: async () => [track(roleIds, unitIds)] },
    events: { list: async () => events },
    kernel: kernelReads,
  })
  return proposer.proposeTurnovers({ now })
}
const shape = (ps: readonly Proposal[]) =>
  ps
    .map((p) => [p.roleId, p.outgoing.userId, p.incoming?.userId ?? null, p.termEnd, p.unitId] as const)
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))

beforeAll(async () => {
  const sql = getDb()
  await setMode('app')
  await applyKernelChain(sql)
  const customerId = requireTenant().id
  await seedKernelBase(sql, customerId)
  const k = await inKernel(sql, customerId, async (tx) => {
    const bodyId = await seedBody(tx, customerId)
    const U = await seedUnit(tx, customerId, bodyId, { kind: 'committee' })
    const people: Record<string, { personId: string; subject: string | null }> = {}
    for (const p of ['alice', 'bob', 'carla', 'dave', 'erin', 'frank', 'gina', 'hana', 'ida', 'jana', 'kim', 'lena', 'member', 'olga', 'ivy', 'jo', 'mona', 'pam', 'quin', 'rhea', 'assigner']) people[p] = await seedPerson(tx, customerId)
    const sub = Object.fromEntries(Object.entries(people).map(([n, v]) => [n, v.subject!])) as Record<string, string>
    const base = { bodyId, createdBy: { kind: 'person', personId: people.assigner!.personId } as const }
    // one legacy office per case (the id every binding stores is the seat's app id)
    const role: Record<string, string> = {}
    const seat: Record<string, string> = {}
    for (const c of ['late', 'soon', 'swap', 'today', 'endnow', 'recalled', 'expired', 'lapsed', 'gap', 'refill', 'reelect']) {
      role[c] = randomUUID()
      seat[c] = await seedSeat(tx, customerId, { bodyId, unitId: U.unitId, title: name(c), fillMode: 'appointment', appSeatId: role[c]!, graceDays: 14 })
    }
    const ten = (c: string, p: string, o: Partial<Parameters<typeof seedTenure>[2]>) => seedTenure(tx, customerId, { ...base, seatId: seat[c]!, personId: people[p]!.personId, ...o })
    await ten('late', 'alice', { startsOn: sqlDay(-300), plannedEndOn: sqlDay(-3) }) // in grace: the late handover
    await ten('soon', 'bob', { startsOn: sqlDay(-300), plannedEndOn: sqlDay(30) })
    await ten('swap', 'carla', { startsOn: sqlDay(-300), endedOn: sqlDay(10), endReason: 'term_end' }) // an end that was set ...
    await ten('swap', 'dave', { startsOn: sqlDay(11), plannedEndOn: sqlDay(400) }) // ... and the successor the day after
    await ten('today', 'erin', { startsOn: sqlDay(-300), plannedEndOn: sqlDay(0) }) // ends today: held to the end of the day
    await ten('endnow', 'frank', { startsOn: sqlDay(-300), endedOn: sqlDay(0), endReason: 'removed', endedAt: 'now()' }) // ended at once: no holder
    const recalled = await ten('recalled', 'gina', { startsOn: sqlDay(-300), endedOn: sqlDay(0), endReason: 'removed', endedAt: 'now()' })
    await seedTenureNote(tx, customerId, { bodyId, tenureId: recalled, note: 'recalled' })
    await ten('expired', 'hana', { startsOn: sqlDay(-300), plannedEndOn: sqlDay(-30) }) // past planned end plus grace: ends by date, a late handover
    await ten('lapsed', 'mona', { startsOn: sqlDay(-300), endedOn: sqlDay(-1), endReason: 'term_end' }) // an end that was set and passed yesterday: no grace, a late handover
    // an office filled again: the old term was closed as `succeeded` (it reads as ended by date) when the successor started
    // the day after: app mode archived the predecessor at the assignment, so neither model proposes a late handover for them
    await ten('refill', 'pam', { startsOn: sqlDay(-300), endedOn: sqlDay(-41), endReason: 'succeeded' })
    await ten('refill', 'quin', { startsOn: sqlDay(-40), plannedEndOn: sqlDay(20) })
    // the same person re-elected: the old term must not hide the real end of the new one
    await ten('reelect', 'rhea', { startsOn: sqlDay(-300), endedOn: sqlDay(-21), endReason: 'succeeded' })
    await ten('reelect', 'rhea', { startsOn: sqlDay(-20), plannedEndOn: sqlDay(30) })
    // an end that was set, and a successor who starts later than the day after: the roster of that day does not show them
    await ten('gap', 'ivy', { startsOn: sqlDay(-300), endedOn: sqlDay(10), endReason: 'term_end' })
    await ten('gap', 'jo', { startsOn: sqlDay(15), plannedEndOn: sqlDay(400) })
    // an office created after the cutover (no app seat id), held by ida; a person with an end of membership
    const kernelOnlySeat = await seedSeat(tx, customerId, { bodyId, unitId: U.unitId, title: name('kernel-only'), fillMode: 'appointment', appSeatId: null })
    await seedTenure(tx, customerId, { ...base, seatId: kernelOnlySeat, personId: people.ida!.personId, startsOn: sqlDay(-10), plannedEndOn: sqlDay(5) })
    await seedMembership(tx, customerId, { bodyId, unitId: U.unitId, personId: people.jana!.personId, kind: 'elected_member', validFrom: sqlDay(-100), validUntil: sqlDay(15) })
    await seedMembership(tx, customerId, { bodyId, unitId: U.unitId, personId: people.member!.personId, kind: 'elected_member', validFrom: sqlDay(-100) })
    // a membership only the kernel model holds, with an end; and one the way the backfill leaves a legacy term end: open
    await seedMembership(tx, customerId, { bodyId, unitId: U.unitId, personId: people.lena!.personId, kind: 'elected_member', validFrom: sqlDay(-100), validUntil: sqlDay(12) })
    await seedMembership(tx, customerId, { bodyId, unitId: U.unitId, personId: people.olga!.personId, kind: 'elected_member', validFrom: sqlDay(-100) })
    return { unit: U.appUnitId!, sub, role, kernelOnlySeatId: kernelOnlySeat }
  })
  fx = k
  // the legacy tables, in app mode (the freeze is inert)
  await sql`INSERT INTO org_units (id, name, kind, description) VALUES (${fx.unit}, ${name('Unit')}, 'committee', ${MARK})`
  const mem = (p: string, termEnd: string | null) =>
    sql.unsafe(`INSERT INTO org_unit_members (org_unit_id, user_keycloak_id, membership_type, voting, term_end, joined_at) VALUES ($1, $2, 'elected', true, ${termEnd ?? 'NULL'}, now())`, [fx.unit, fx.sub[p]!])
  await mem('jana', sqlDay(15))
  await mem('member', null)
  await mem('kim', sqlDay(18)) // a member only the legacy tables hold, with a term end
  await mem('olga', sqlDay(9)) // a legacy term end the backfill keeps only as a note: the kernel membership is open
  for (const c of ['late', 'soon', 'swap', 'today', 'endnow', 'recalled', 'expired', 'lapsed', 'gap', 'refill', 'reelect']) {
    await sql`INSERT INTO committee_roles (id, org_unit_id, name, election_method, is_elected, grace_period_days) VALUES (${fx.role[c]!}, ${fx.unit}, ${name(c)}, 'manual', false, 14)`
  }
  const asg = (c: string, p: string, start: string, end: string) =>
    sql.unsafe(`INSERT INTO role_assignments (role_id, user_keycloak_id, start_date, end_date, assigned_by_keycloak_id) VALUES ($1, $2, ${start}, ${end}, $3)`, [fx.role[c]!, fx.sub[p]!, fx.sub.assigner!])
  await asg('late', 'alice', sqlDay(-300), sqlDay(-3))
  await asg('soon', 'bob', sqlDay(-300), sqlDay(30))
  await asg('swap', 'carla', sqlDay(-300), sqlDay(10))
  await asg('swap', 'dave', sqlDay(11), sqlDay(400))
  await asg('today', 'erin', sqlDay(-300), sqlDay(0))
  await asg('expired', 'hana', sqlDay(-300), sqlDay(-30)) // legacy: still active, a late handover for good
  await asg('lapsed', 'mona', sqlDay(-300), sqlDay(-1))
  await asg('refill', 'quin', sqlDay(-40), sqlDay(20)) // the predecessor's row is archived at the assignment: legacy has the current row only
  await asg('reelect', 'rhea', sqlDay(-20), sqlDay(30))
  await asg('gap', 'ivy', sqlDay(-300), sqlDay(10))
  await asg('gap', 'jo', sqlDay(15), sqlDay(400))
  // an office only the legacy tables hold: a read that ignores the roster flag cannot pass for the kernel model
  fx.role.legacyOnly = randomUUID()
  await sql`INSERT INTO committee_roles (id, org_unit_id, name, election_method, is_elected, grace_period_days) VALUES (${fx.role.legacyOnly}, ${fx.unit}, ${name('legacy-only')}, 'manual', false, 14)`
  await asg('legacyOnly', 'kim', sqlDay(-300), sqlDay(20))
}, 120_000)

beforeEach(async () => {
  await setMode('app')
})
afterAll(async () => {
  const sql = getDb()
  await sql`DELETE FROM rollout_flag`
  resetRolloutCacheForTest()
  await sql`DELETE FROM org_units WHERE description = ${MARK}`
})

const PARITY = ['late', 'soon', 'swap', 'today', 'endnow', 'recalled', 'expired', 'lapsed', 'refill', 'reelect'] as const

describe('the turnover proposals: app mode and kernel mode answer the same', () => {
  it('for the offices both models hold (a late handover in grace, one ending soon, a successor the day after an end that was set, one ending today, an end now, a recall, two late handovers: past planned end plus grace and an end that passed yesterday)', async () => {
    const ids = PARITY.map((c) => fx.role[c]!)
    const app = shape(await proposals(ids))
    await setMode('kernel')
    const kernel = shape(await proposals(ids))
    expect(kernel).toEqual(app)
    const bySub = (u: string) => Object.entries(fx.sub).find(([, v]) => v === u)![0]
    expect(app.map((p) => [bySub(p[1]), p[2] === null ? null : bySub(p[2]), p[3]])).toEqual(
      expect.arrayContaining([
        ['alice', null, dayOf(-3)], // late: proposed
        ['bob', null, dayOf(30)],
        ['carla', 'dave', dayOf(10)], // the successor is found
        ['erin', null, dayOf(0)], // ends today: proposed
        ['hana', null, dayOf(-30)], // past planned end plus grace: still a late handover
        ['mona', null, dayOf(-1)], // an end that was set and passed yesterday: still a late handover
        ['quin', null, dayOf(20)], // the office was filled again: only the current holder
        ['rhea', null, dayOf(30)], // re-elected: the real end of the new term, not the old one
      ]),
    )
    // an office that ended at once (an end now, a recall) is no holder and proposes nothing, in either mode
    for (const [, outgoing] of app) expect([fx.sub.frank, fx.sub.gina]).not.toContain(outgoing)
    for (const [, outgoing] of kernel) expect([fx.sub.frank, fx.sub.gina]).not.toContain(outgoing)
  })

  it('an office that was filled again (by another person, or the same one re-elected) has no late handover of the old term in either mode', async () => {
    const ids = [fx.role.refill!, fx.role.reelect!]
    const app = shape(await proposals(ids))
    await setMode('kernel')
    const kernel = shape(await proposals(ids))
    expect(kernel).toEqual(app)
    expect(app).toEqual(
      [
        [fx.role.refill, fx.sub.quin, null, dayOf(20), fx.unit],
        [fx.role.reelect, fx.sub.rhea, null, dayOf(30), fx.unit],
      ].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    )
  })

  it('a handover signed for the planned end of the old term does not bring the old term back after the succession moved the end day (both modes, with and without the event)', async () => {
    const ids = [fx.role.refill!, fx.role.reelect!]
    const signed = (outgoing: string, termEnd: string): EventSummary =>
      ({ id: randomUUID(), trackId: '0192f0c4-0000-7000-8000-0000000000a1', state: 'SIGNED', outgoingUserId: outgoing, incomingUserId: null, termEnd, frozen: true, snapshotId: null, createdAt: now.toISOString(), signedAt: now.toISOString() }) as EventSummary
    // signed for the day the old term was planned to end, which is not the day the succession closed it
    const events = [signed(fx.sub.pam!, dayOf(-30)), signed(fx.sub.rhea!, dayOf(-10))]
    const app = shape(await proposals(ids, [], events))
    await setMode('kernel')
    const kernel = shape(await proposals(ids, [], events))
    expect(kernel).toEqual(app)
    expect(kernel.map((p) => p[1])).not.toContain(fx.sub.pam)
    // the same list without the events is the same list: nothing was needed to keep the old term out
    expect(shape(await proposals(ids))).toEqual(kernel)
  })

  it('follows the flag: an office only the legacy tables hold is proposed in app mode and not in kernel mode', async () => {
    const asked = [fx.role.legacyOnly!]
    expect(shape(await proposals(asked)).map((p) => p[1])).toEqual([fx.sub.kim])
    await setMode('kernel')
    expect(await proposals(asked)).toEqual([])
  })

  it('a member with an end of membership both models hold: the same proposal in both modes', async () => {
    const only = (ps: readonly Proposal[]) => shape(ps.filter((p) => p.outgoing.userId === fx.sub.jana))
    const app = only(await proposals([], [fx.unit]))
    await setMode('kernel')
    const kernel = only(await proposals([], [fx.unit]))
    expect(kernel).toEqual(app)
    expect(app).toEqual([[null, fx.sub.jana, null, dayOf(15), fx.unit]])
  })

  it('follows the flag for the members: a legacy-only member end shows in app mode only, a kernel-only membership end in kernel mode only', async () => {
    const who = (ps: readonly Proposal[]) => ps.map((p) => p.outgoing.userId).sort((a, b) => a.localeCompare(b))
    const mine = (ids: readonly string[]) => ids.filter((u) => [fx.sub.kim, fx.sub.lena, fx.sub.jana, fx.sub.olga].includes(u))
    const app = mine(who(await proposals([], [fx.unit])))
    expect(app).toContain(fx.sub.kim)
    expect(app).not.toContain(fx.sub.lena)
    await setMode('kernel')
    const kernel = mine(who(await proposals([], [fx.unit])))
    expect(kernel).toContain(fx.sub.lena)
    expect(kernel).not.toContain(fx.sub.kim)
  })

  it('NAMED DIFFERENCE: a legacy term end the backfill keeps only as a note is proposed in app mode and not in kernel mode (the kernel membership is open)', async () => {
    expect((await proposals([], [fx.unit])).map((p) => p.outgoing.userId)).toContain(fx.sub.olga)
    await setMode('kernel')
    expect((await proposals([], [fx.unit])).map((p) => p.outgoing.userId)).not.toContain(fx.sub.olga)
  })

  it('NAMED DIFFERENCE: a successor who starts later than the day after the end that was set is found in app mode and not in kernel mode', async () => {
    const [app] = await proposals([fx.role.gap!])
    expect(app).toMatchObject({ outgoing: { userId: fx.sub.ivy }, incoming: { userId: fx.sub.jo } })
    await setMode('kernel')
    const [kernel] = await proposals([fx.role.gap!])
    expect(kernel).toMatchObject({ outgoing: { userId: fx.sub.ivy }, incoming: null, termEnd: app!.termEnd })
  })

  it('an office created after the cutover (no legacy id) is addressed by its seat id and proposed in kernel mode only', async () => {
    const seatId = fx.kernelOnlySeatId
    expect(shape(await proposals([seatId]))).toEqual([])
    await setMode('kernel')
    expect(shape(await proposals([seatId]))).toEqual([[seatId, fx.sub.ida, null, dayOf(5), fx.unit]])
  })

  it('the rows carry no kernel tenure id: the row id is made from the office, the person and the dates', async () => {
    await setMode('kernel')
    const rows = await kernelReads.roleAssignments([fx.role.soon!])
    expect(rows).toHaveLength(1)
    expect(rows[0]!.id).toBe(`${fx.role.soon}:${fx.sub.bob}::${dayOf(30)}`)
  })
})

describe('offices and people: the roster port answers both modes', () => {
  it('a stored legacy office id resolves in both modes; an office created after the cutover resolves by its seat id in kernel mode', async () => {
    const asked = [fx.role.soon!, fx.kernelOnlySeatId]
    const app = await kernelRoleUnits(asked)
    expect([...app.entries()]).toEqual([[fx.role.soon, fx.unit]])
    await setMode('kernel')
    const kernel = await kernelRoleUnits(asked)
    expect(Object.fromEntries(kernel)).toEqual({ [fx.role.soon!]: fx.unit, [fx.kernelOnlySeatId]: fx.unit })
  })

  it('the pickers and the names of a binding come from the port in both modes', async () => {
    const mine = (offices: readonly { id: string }[]) => offices.filter((o) => [...PARITY.map((c) => fx.role[c]), fx.kernelOnlySeatId].includes(o.id)).map((o) => o.id).sort()
    const app = await pickerOptions()
    expect(mine(app.roles)).toEqual(PARITY.map((c) => fx.role[c]!).sort())
    await setMode('kernel')
    const kernel = await pickerOptions()
    expect(mine(kernel.roles)).toEqual([...PARITY.map((c) => fx.role[c]!), fx.kernelOnlySeatId].sort())
    const [card] = await toTrackCards([track([fx.role.soon!, fx.kernelOnlySeatId], [])])
    expect(card!.bindings.map((b) => [b.roleId, b.roleName, b.unitName])).toEqual([
      [fx.role.soon, name('soon'), name('Unit')],
      [fx.kernelOnlySeatId, name('kernel-only'), name('Unit')],
    ])
  })

  it('knownPeople lists the people of the roster with their units in both modes (the members, not the holders)', async () => {
    const ours = (people: readonly { userId: string; unitIds: string[] }[]) => people.filter((p) => [fx.sub.jana, fx.sub.member].includes(p.userId))
    const app = ours(await knownPeople())
    await setMode('kernel')
    const kernel = ours(await knownPeople())
    expect(kernel).toEqual(app)
    expect(app.map((p) => p.userId).sort()).toEqual([fx.sub.jana, fx.sub.member].sort())
    expect(app.every((p) => p.unitIds.includes(fx.unit))).toBe(true)
  })
})
