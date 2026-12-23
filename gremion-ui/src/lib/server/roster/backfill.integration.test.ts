// The cutover backfill (user management, U7; Review Focus 1: cutover fidelity). Real database: the legacy roster tables are written,
// the backfill runs, and what the kernel model says is read back, through SQL and through the roster port's own readers.
import { randomUUID } from 'node:crypto'
import { beforeEach, describe, expect, it } from 'vitest'
import { getDb } from '../db'
import { requireTenant } from '../tenant/context'
import { gatherKeycloak, runBackfill, type BackfillReport } from './backfill'
import { kernelGetActiveAssignment, kernelListHistory, kernelRosterFacts, kernelListActiveRoleNamesForUser } from './read'
import { flipCutover, rollbackCutover, runCutover } from './cutover'
import { RosterPreconditionError, kernelWrite, systemWriter } from './system-writer'
import { applyKernelChain } from './testing/apply-kernel-chain'
import { createThrowawayDb } from './testing/throwaway-db'
import { accounts, fakeKc, legacy, realmKc, resetRosterWorld, sub } from './testing/backfill-world'
import { inKernel, seedKernelBase } from './testing/idt-fixture'
import { listHistory } from '../governance/governance-db'

const ACTOR = '0192f3e0-1a2b-7c3d-8e4f-0123456789a1'
let customerId: string
beforeEach(async () => {
  customerId = (await resetRosterWorld()).customerId
}, 120_000)

const rows = async <T>(q: string, params: unknown[] = []): Promise<T[]> => inKernel(getDb(), customerId, async (tx) => (await tx.unsafe(q, params as never[])) as unknown as T[])
const one = async <T>(q: string, params: unknown[] = []): Promise<T> => (await rows<T>(q, params))[0] as T
const run = (kc: ReturnType<typeof fakeKc>, o: { dryRun?: boolean } = {}): Promise<BackfillReport> => runBackfill({ kc, actorId: ACTOR, ...o })

/** The content of every row the backfill may touch: equal before and after a run means the run wrote nothing. */
const modelHash = () =>
  one<Record<string, string>>(
    `SELECT (SELECT md5(string_agg(t::text, '' ORDER BY person_id)) FROM idt.person t) AS p,
            (SELECT md5(string_agg(t::text, '' ORDER BY membership_id)) FROM idt.membership t) AS m,
            (SELECT md5(string_agg(t::text, '' ORDER BY tenure_id)) FROM idt.tenure t) AS t,
            (SELECT md5(string_agg(t::text, '' ORDER BY grant_id)) FROM idt.authz_grant t) AS g,
            (SELECT md5(string_agg(t::text, '' ORDER BY change_id)) FROM idt.roster_change t) AS rc`,
  )

/** Two runs are verified, and one more writes nothing. */
async function settles(kc: ReturnType<typeof fakeKc>): Promise<BackfillReport> {
  for (const again of [1, 2]) {
    const r = await run(kc)
    expect(r.quarantined, `run ${again}`).toEqual([])
    expect(r.verify.diffs, `run ${again}`).toEqual([])
    expect(r.state, `run ${again}`).toBe('verified')
  }
  const before = await modelHash()
  const last = await run(kc)
  expect(last.state).toBe('verified')
  expect(await modelHash()).toEqual(before)
  return last
}

const day = async (offset: number) => (await one<{ d: string }>(`SELECT (current_date + $1::int)::text AS d`, [offset])).d

/** The rows of one office in the kernel model, by start day. */
const tenuresOf = (seat: string) =>
  rows<{ sub: string | null; starts: string; ended: string | null; codes: string[] }>(
    `SELECT p.idp_subject AS sub, t.starts_on::text AS starts, t.ended_on::text AS ended, t.warning_codes AS codes FROM idt.tenure t JOIN idt.person p ON p.person_id = t.person_id WHERE t.seat_id = (SELECT seat_id FROM idt.seat WHERE app_seat_id = $1) ORDER BY t.starts_on`,
    [seat],
  )

/** The rows of one office by start day: subject (null = the erased placeholder), parked (a start before 1911), warning codes. */
const officeRows = async (seat: string): Promise<[string | null, boolean, string[]][]> => (await tenuresOf(seat)).map((t) => [t.sub, t.starts < '1911-01-01', t.codes])
const parkedNotes = async () => (await rows<{ before: unknown }>(`SELECT before FROM idt.roster_change WHERE basis_note = 'superseded_record_parked' ORDER BY change_id`)).map((r) => r.before)

/** A kernel model as before any run; the legacy roster is kept. */
async function resetKernelModel(): Promise<void> {
  const schema = getDb()
  await schema.unsafe('DROP SCHEMA IF EXISTS idt CASCADE')
  await applyKernelChain(schema)
  await seedKernelBase(schema, customerId)
  await inKernel(schema, customerId, async (tx) => {
    await tx`INSERT INTO idt.org_unit_kind (kind_key, customer_id, level, label_de, label_en, can_hold_seats, origin, created_by_kind, updated_by_kind)
             VALUES ('verwaltung', ${customerId}, 'body', 'verwaltung', 'administration', true, 'vendor_default', 'system', 'system')
             ON CONFLICT (kind_key) DO NOTHING`
  })
}

/** A small customer: one council with a committee, a group, offices, and the people of every kind. */
async function seedCustomer() {
  const p = { admin: sub(), itAdmin: sub(), el: sub(), vot: sub(), helper: sub(), emp: sub(), gone: sub(), chair: sub(), treas: sub(), prev: sub(), recalled: sub(), outsider: sub(), plain: sub() }
  const council = await legacy.unit({ name: 'Council', kind: 'council' })
  const committee = await legacy.unit({ name: 'Committee', parent: council, kind: 'committee' })
  const group = await legacy.unit({ name: 'Group', kind: 'group' })
  await legacy.member({ unit: committee, sub: p.el, type: 'elected', voting: true, termStart: "current_date - 100" })
  await legacy.member({ unit: committee, sub: p.vot, type: 'unelected', voting: true }) // the legacy default row
  await legacy.member({ unit: committee, sub: p.helper, type: 'unelected', voting: false })
  await legacy.member({ unit: committee, sub: p.emp, type: 'employee', voting: true, termStart: "current_date + 20", termEnd: "current_date + 400" }) // a future start and a term end: not applied
  await legacy.member({ unit: committee, sub: p.itAdmin, type: 'elected', voting: true, termEnd: "current_date - 3" }) // a past term_end: not applied either
  await legacy.member({ unit: group, sub: p.plain, type: 'unelected', voting: true })
  await legacy.member({ unit: committee, sub: p.gone, type: 'elected', voting: true }) // Keycloak no longer knows this one
  const chair = await legacy.seat({ unit: committee, name: 'Chair', method: 'helios', elected: true, grace: 30 })
  const treas = await legacy.seat({ unit: committee, name: 'Treasurer', method: 'manual', elected: true }) // the legacy default: manual + is_elected
  const sec = await legacy.seat({ unit: committee, name: 'Secretary', method: 'poll', elected: false, grace: 400 })
  await legacy.assignment({ seat: chair, sub: p.chair, start: 'current_date - 60', end: 'current_date + 100', helios: randomUUID() })
  await legacy.assignment({ seat: treas, sub: p.treas, start: 'current_date - 120', end: 'current_date - 3', status: 'grace', helios: 'ballot-2026-text' })
  return { p, council, committee, group, seats: { chair, treas, sec } }
}

const kcFor = (c: Awaited<ReturnType<typeof seedCustomer>>, extra: { roles?: Record<string, string[]>; groups?: Record<string, string[]> } = {}) => {
  const known = Object.entries(c.p).filter(([k]) => k !== 'gone').map(([, id]) => id)
  return fakeKc({ users: accounts(...known), roles: { 'council-admin': [c.p.admin], 'it-admin': [c.p.itAdmin], ...extra.roles }, groups: extra.groups })
}

describe('maps every row and rule', () => {
  it('maps the participation kinds, the dates, the offices and the people, and every count is equal', async () => {
    const c = await seedCustomer()
    const r = await run(kcFor(c))
    expect(r.quarantined).toEqual([])
    expect(r.verify.diffs).toEqual([])
    expect(r.state).toBe('verified')
    // structure: one body per root, one unit per committee, in its root's body
    expect(r.counts.bodies).toEqual({ legacy: 2, idt: 2 })
    expect(r.counts.org_units).toEqual({ legacy: 3, idt: 3 })
    const units = await rows<{ app_unit_id: string; kind_key: string; body_kind: string; same_body: boolean }>(
      `SELECT u.app_unit_id::text, u.kind_key, b.kind_key AS body_kind, true AS same_body FROM idt.org_unit u JOIN idt.body b ON b.body_id = u.body_id WHERE u.app_unit_id IS NOT NULL ORDER BY u.name`,
    )
    expect(units.map((u) => [u.kind_key, u.body_kind])).toEqual([['committee', 'stura'], ['council', 'stura'], ['group', 'initiative']])

    // participation kinds, voting flags, grants by derived role
    const m = await rows<{ sub: string; kind: string; voting: boolean; from: string; until: string | null }>(
      `SELECT p.idp_subject AS sub, m.participation_kind AS kind, m.voting, m.valid_from::text AS from, m.valid_until::text AS until
         FROM idt.membership m JOIN idt.person p ON p.person_id = m.person_id`,
    )
    const by = (s: string) => m.find((x) => x.sub === s)!
    expect(by(c.p.el)).toMatchObject({ kind: 'elected_member', voting: true })
    expect(by(c.p.vot)).toMatchObject({ kind: 'initiative_member', voting: true })
    expect(by(c.p.helper)).toMatchObject({ kind: 'non_voting_helper', voting: false })
    expect(by(c.p.emp)).toMatchObject({ kind: 'employee', voting: true, until: null })
    const grants = await rows<{ sub: string; role_key: string }>(`SELECT p.idp_subject AS sub, g.role_key FROM idt.authz_grant g JOIN idt.person p ON p.person_id = g.subject_person_id WHERE g.source = 'membership_default' AND g.state = 'active'`)
    const roleOf = (s: string) => grants.filter((g) => g.sub === s).map((g) => g.role_key)
    expect(roleOf(c.p.vot)).toEqual(['member']) // an unelected voting member keeps member rights
    expect(roleOf(c.p.helper)).toEqual(['helper'])
    expect(roleOf(c.p.plain)).toEqual(['member']) // also in a group: the group setting is NULL
    expect((await one<{ n: string }>(`SELECT count(*) AS n FROM idt.org_unit WHERE member_role_key IS NOT NULL`)).n).toBe('0')

    // a NULL term_start opens at the join day; a future start is capped to today; no term_end is applied; the dates are kept as notes
    expect(by(c.p.vot).from).toBe('2025-03-01')
    expect(by(c.p.emp).from).toBe((await one<{ d: string }>(`SELECT current_date::text AS d`)).d)
    expect(by(c.p.itAdmin).until).toBeNull()
    expect(r.remapped.termDates).toBe(2)
    expect((await one<{ n: string }>(`SELECT count(*) AS n FROM idt.roster_change WHERE basis_note = 'term_dates_kept'`)).n).toBe('2')

    // offices: the kinds of filling, the grace days (clamped to 90), an empty bundle role of their own owned by the unit
    const seats = await rows<{ title: string; fill_mode: string; grace_days: number; conferred_role_key: string; owner: string; scope_level: string; caps: string[] }>(
      `SELECT s.title, s.fill_mode, s.grace_days, s.conferred_role_key, r.owner_org_unit_id::text AS owner, r.scope_level, r.capability_keys AS caps FROM idt.seat s JOIN idt.role r ON r.role_key = s.conferred_role_key ORDER BY s.title`,
    )
    expect(seats.map((s) => [s.title, s.fill_mode, s.grace_days])).toEqual([['Chair', 'direct_election', 30], ['Secretary', 'direct_election', 90], ['Treasurer', 'appointment', 14]])
    for (const s of seats) expect(s).toMatchObject({ scope_level: 'body', caps: [] })
    expect(seats[0]!.conferred_role_key).toBe(`ofc_${c.seats.chair.replace(/-/g, '').slice(0, 12)}`)
    expect(r.remapped).toMatchObject({ graceClamped: 1, manualElected: 1, electedDiffers: 2 }) // Treasurer is manual + is_elected; Secretary (poll) is not is_elected

    // tenures: active and grace are open with the end as the planned end; a non-uuid election id is a note, a uuid the mandate reference
    const t = await rows<{ title: string; ended_on: string | null; planned: string; source: string; has_ref: boolean }>(
      `SELECT s.title, t.ended_on::text, t.planned_end_on::text AS planned, t.source, t.mandate_beschluss_ref IS NOT NULL AS has_ref FROM idt.tenure t JOIN idt.seat s ON s.seat_id = t.seat_id ORDER BY s.title`,
    )
    expect(t.map((x) => [x.title, x.ended_on, x.source, x.has_ref])).toEqual([['Chair', null, 'election', true], ['Treasurer', null, 'election', false]])
    expect((await one<{ n: string }>(`SELECT count(*) AS n FROM idt.roster_change WHERE basis_note = 'election_ref_text'`)).n).toBe('1')
    expect(r.counts['grants.office']).toEqual({ legacy: 2, idt: 2 })
    // grace is derived, never stored: the treasurer's planned end (3 days ago) is inside the 14 grace days, so the office is still held
    expect(await kernelListActiveRoleNamesForUser(c.p.treas)).toEqual(['Treasurer'])
  })

  it('keeps the join date and the creation date: membership.created_at = joined_at, tenure.created_at = the legacy created_at', async () => {
    const c = await seedCustomer()
    await run(kcFor(c))
    const m = await one<{ at: string }>(`SELECT m.created_at::text AS at FROM idt.membership m JOIN idt.person p ON p.person_id = m.person_id WHERE p.idp_subject = $1`, [c.p.el])
    expect(m.at).toContain('2025-03-01 09:00:00')
    const t = await one<{ at: string }>(`SELECT t.created_at::text AS at FROM idt.tenure t JOIN idt.person p ON p.person_id = t.person_id WHERE p.idp_subject = $1`, [c.p.chair])
    expect(t.at).toContain('2026-01-05 10:00:00')
  })
})

describe('a recalled or replaced holder never reads as holding the office (planned end in the future, archived before it)', () => {
  it('closes the tenure at the archive day: no live seat_tenure grant, absent from the active assignment and the facts, present in the history with the legacy created_at', async () => {
    const c = await seedCustomer()
    const seat = await legacy.seat({ unit: c.committee, name: 'Deputy', method: 'manual', elected: false })
    // THE shape: a history row whose end_date (the planned end) is in the future, archived 5 days ago
    await legacy.history({ seat, sub: c.p.recalled, start: 'current_date - 60', end: 'current_date + 200', reason: 'recalled', createdAt: "now() - interval '5 days'" })
    const r = await run(kcFor(c))
    expect(r.quarantined).toEqual([])
    expect(r.state).toBe('verified')
    expect(r.remapped).toMatchObject({ recalled: 1, endCutShort: 1 })

    const t = await one<{ ended_on: string; archive_day: string; planned: string; ended_at: string; created_at: string; live: boolean; reason: string; tenure_id: string }>(
      `SELECT t.tenure_id::text, t.ended_on::text, (current_date - 5)::text AS archive_day, t.planned_end_on::text AS planned, t.ended_at::text, t.created_at::text, idt.is_live(t.starts_on, t.ended_on, t.ended_at) AS live, t.end_reason AS reason
         FROM idt.tenure t JOIN idt.seat s ON s.seat_id = t.seat_id WHERE s.title = 'Deputy'`,
    )
    expect(t.ended_on).toBe(t.archive_day) // not later than the archive day
    expect(t.planned > t.ended_on).toBe(true) // the legacy planned end is kept
    expect(t.live).toBe(false)
    expect(t.reason).toBe('removed')
    expect(t.created_at).toBe(t.ended_at) // the legacy history row has one timestamp: created_at

    // no live seat_tenure grant for them
    expect((await one<{ n: string }>(`SELECT count(*) AS n FROM idt.authz_grant WHERE origin_tenure_id = $1 AND state IN ('active', 'scheduled')`, [t.tenure_id])).n).toBe('0')
    // never the active assignment, never a holder in the facts, never in their active role names
    expect(await kernelGetActiveAssignment(seat)).toBeNull()
    const facts = await kernelRosterFacts(c.committee)
    expect(facts.holders.map((h) => h.userId)).not.toContain(c.p.recalled)
    expect(await kernelListActiveRoleNamesForUser(c.p.recalled)).toEqual([])
    // the history shows the row: recalled, the legacy end date reads the archive day (a named difference), the creation instant is the legacy created_at
    const h = (await kernelListHistory(c.committee)).find((x) => x.user_keycloak_id === c.p.recalled)!
    expect(h).toMatchObject({ role_id: seat, ended_reason: 'recalled' })
    const [legacyRow] = (await getDb()`SELECT created_at FROM role_assignment_history WHERE user_keycloak_id = ${c.p.recalled}`) as unknown as { created_at: Date }[]
    expect(new Date(h.created_at).getTime()).toBe(new Date(legacyRow!.created_at).getTime())
    // the recall is one note with the exact string the reader matches
    expect((await one<{ n: string }>(`SELECT count(*) AS n FROM idt.roster_change WHERE tenure_id = $1 AND basis_note = 'recalled' AND basis_kind = 'paper'`, [t.tenure_id])).n).toBe('1')
  })

  it('a vacated assignment whose end lies in the future closes at the backfill day, not at that end', async () => {
    const c = await seedCustomer()
    const seat = await legacy.seat({ unit: c.committee, name: 'Vacated', method: 'manual' })
    await legacy.assignment({ seat, sub: c.p.prev, start: 'current_date - 20', end: 'current_date + 90', status: 'vacated' })
    const r = await run(kcFor(c))
    expect(r.state).toBe('verified')
    const t = await one<{ ended_on: string; today: string; live: boolean }>(`SELECT t.ended_on::text, current_date::text AS today, idt.is_live(t.starts_on, t.ended_on, t.ended_at) AS live FROM idt.tenure t JOIN idt.seat s ON s.seat_id = t.seat_id WHERE s.title = 'Vacated'`)
    expect(t.ended_on).toBe(t.today)
    expect(t.live).toBe(false)
    expect(await kernelGetActiveAssignment(seat)).toBeNull()
  })
})

describe('succession, erased holders and unknown people', () => {
  it('a same-day succession: the predecessor ends the day before the successor starts, with a note', async () => {
    const c = await seedCustomer()
    const seat = await legacy.seat({ unit: c.committee, name: 'Rotating', method: 'manual' })
    await legacy.history({ seat, sub: c.p.prev, start: 'current_date - 80', end: 'current_date - 20', reason: 'expired' })
    await legacy.assignment({ seat, sub: c.p.chair, start: 'current_date - 20', end: 'current_date + 100' })
    const r = await run(kcFor(c))
    expect(r.quarantined).toEqual([])
    expect(r.remapped.successionShifts).toBe(1)
    const pred = await one<{ ended_on: string; day_before: string }>(
      `SELECT t.ended_on::text, (current_date - 21)::text AS day_before FROM idt.tenure t JOIN idt.person p ON p.person_id = t.person_id JOIN idt.seat s ON s.seat_id = t.seat_id WHERE s.title = 'Rotating' AND p.idp_subject = $1`,
      [c.p.prev],
    )
    expect(pred.ended_on).toBe(pred.day_before)
    expect((await one<{ n: string }>(`SELECT count(*) AS n FROM idt.roster_change WHERE basis_note = 'succession_day_shift'`)).n).toBe('1')
  })

  it('a history row with no holder goes to the shared erased placeholder person; a subject Keycloak no longer knows is a disabled unknown_member, the run is not blocked', async () => {
    const c = await seedCustomer()
    const seat = await legacy.seat({ unit: c.committee, name: 'Erased', method: 'manual' })
    await legacy.history({ seat, sub: null, start: 'current_date - 300', end: 'current_date - 250' })
    await legacy.history({ seat, sub: null, start: 'current_date - 200', end: 'current_date - 150' })
    const r = await run(kcFor(c))
    expect(r.state).toBe('verified')
    expect(r.remapped.noKcUser).toBe(1)
    expect((await one<{ n: string }>(`SELECT count(DISTINCT person_id) AS n FROM idt.tenure t JOIN idt.seat s ON s.seat_id = t.seat_id WHERE s.title = 'Erased'`)).n).toBe('1')
    const unknown = await one<{ display_name: string; account_state: string }>(`SELECT display_name, account_state FROM idt.person WHERE idp_subject = $1`, [c.p.gone])
    expect(unknown).toEqual({ display_name: 'unknown_member', account_state: 'disabled' })
    // read back through the reader: an erased holder reads as no subject
    const h = (await kernelListHistory(c.committee)).filter((x) => x.role_id === seat)
    expect(h.map((x) => x.user_keycloak_id)).toEqual([null, null])
  })

  it('two overlapping live assignments of one office: the root is quarantined, nothing of it is written, the run is blocked; another root is written', async () => {
    const c = await seedCustomer()
    const seat = await legacy.seat({ unit: c.committee, name: 'Clash', method: 'manual' })
    const a = await legacy.assignment({ seat, sub: c.p.chair, start: 'current_date - 30', end: 'current_date + 100' })
    const b = await legacy.assignment({ seat, sub: c.p.treas, start: 'current_date - 20', end: 'current_date + 100' })
    const r = await run(kcFor(c))
    expect(r.state).toBe('blocked')
    expect(r.quarantined).toHaveLength(1)
    expect(r.quarantined[0]).toMatchObject({ table: 'role_assignments', code: '23P01' })
    expect([a, b]).toContain(r.quarantined[0]!.id)
    // nothing half written for the council root; the group root is there
    expect((await one<{ n: string }>(`SELECT count(*) AS n FROM idt.org_unit WHERE app_unit_id = $1`, [c.council])).n).toBe('0')
    expect((await one<{ n: string }>(`SELECT count(*) AS n FROM idt.org_unit WHERE app_unit_id = $1`, [c.committee])).n).toBe('0')
    expect((await one<{ n: string }>(`SELECT count(*) AS n FROM idt.org_unit WHERE app_unit_id = $1`, [c.group])).n).toBe('1')
    // and the flag was never touched by a run
    expect((await getDb()`SELECT 1 FROM rollout_flag WHERE key = 'roster.source'`).length).toBe(0)
  })
})

describe('admins, staff groups, idempotence', () => {
  it('a council admin who sits on no roster gets a person, one customer-scoped grant in the administration body and one admin.grant audit entry', async () => {
    const c = await seedCustomer()
    const r = await run(kcFor(c))
    expect(r.state).toBe('verified')
    expect(r.admins).toMatchObject({ council_admin: 1, it_admin: 1 })
    const g = await rows<{ role_key: string; source: string; resource_id: string | null; body_kind: string; id: string; person: string }>(
      `SELECT g.role_key, g.source, g.resource_id::text, b.kind_key AS body_kind, g.body_id::text AS id, p.person_id::text AS person FROM idt.authz_grant g JOIN idt.body b ON b.body_id = g.body_id JOIN idt.person p ON p.person_id = g.subject_person_id WHERE p.idp_subject = $1`,
      [c.p.admin],
    )
    expect(g).toHaveLength(1)
    expect(g[0]).toMatchObject({ role_key: 'council_admin', source: 'migration', resource_id: null, body_kind: 'verwaltung' })
    const audits = (await getDb()`SELECT user_id, new_value FROM audit_log WHERE field = 'admin.grant' AND new_value = ${`${g[0]!.id}:${g[0]!.person}:migration`}`) as unknown as { user_id: string; new_value: string }[]
    expect(audits).toHaveLength(1)
    expect(audits[0]!.user_id).toBe(ACTOR)
    expect(audits[0]!.new_value).not.toContain('@')
  })

  it('never derives a grant from a staff group: a person in the admin group without the realm role is counted, not granted', async () => {
    const c = await seedCustomer()
    const stranger = sub()
    const kc = fakeKc({ users: accounts(...Object.values(c.p).filter((s) => s !== c.p.gone), stranger), roles: { 'council-admin': [c.p.admin], 'it-admin': [c.p.itAdmin] }, groups: { admin: [c.p.admin, stranger], 'it-admin': [c.p.itAdmin] } })
    const r = await run(kc)
    expect(r.staffGroups).toEqual([{ group: 'admin', withoutRole: 1 }, { group: 'it-admin', withoutRole: 0 }])
    expect((await one<{ n: string }>(`SELECT count(*) AS n FROM idt.person WHERE idp_subject = $1`, [stranger])).n).toBe('0')
    expect((await one<{ n: string }>(`SELECT count(*) AS n FROM idt.authz_grant WHERE source = 'migration'`)).n).toBe('2')
  })

  it('a realm group that carries an admin realm role: its members and the members of its subgroups are granted, the groups are counted, and a repeated run grants nothing twice', async () => {
    const c = await seedCustomer()
    const viaGroup = sub()
    const viaSub = sub()
    const outside = sub()
    const kc = fakeKc({
      users: accounts(...Object.values(c.p).filter((s) => s !== c.p.gone), viaGroup, viaSub, outside),
      roles: { 'council-admin': [c.p.admin], 'it-admin': [c.p.itAdmin] },
      roleGroups: { 'council-admin': ['Vorsitz'] },
      children: { Vorsitz: ['Vorsitz-Vertretung'] },
      groups: { Vorsitz: [viaGroup, c.p.admin], 'Vorsitz-Vertretung': [viaSub], Elsewhere: [outside] },
    })
    for (const again of [1, 2]) {
      const r = await run(kc)
      expect(r.state, `run ${again}`).toBe('verified')
      expect(r.admins, `run ${again}`).toMatchObject({ council_admin: 3, it_admin: 1 }) // the direct holder once, even though a group lists him too
      expect(r.adminGroups, `run ${again}`).toMatchObject({ council_admin: 1, it_admin: 0 })
    }
    const granted = await rows<{ sub: string }>(`SELECT p.idp_subject AS sub FROM idt.authz_grant g JOIN idt.person p ON p.person_id = g.subject_person_id WHERE g.source = 'migration' AND g.role_key = 'council_admin' AND g.state = 'active' ORDER BY 1`)
    expect(granted.map((x) => x.sub).sort()).toEqual([c.p.admin, viaGroup, viaSub].sort())
    expect((await one<{ n: string }>(`SELECT count(*) AS n FROM idt.person WHERE idp_subject = $1`, [outside])).n).toBe('0')
  })

  it('refuses a realm group whose member page is full (it may have been cut): nobody is granted from a partial list', async () => {
    const c = await seedCustomer()
    const crowd = Array.from({ length: 1000 }, () => sub())
    const kc = (members: string[]) => fakeKc({ users: accounts(c.p.admin), roleGroups: { 'council-admin': ['Crowd'] }, groups: { Crowd: members } })
    await expect(gatherKeycloak(kc(crowd), [])).rejects.toThrow('the admin holders cannot be read completely')
    expect((await gatherKeycloak(kc(crowd.slice(1)), [])).holders.get('council_admin')).toHaveLength(999)
    await expect(run(kc(crowd))).rejects.toThrow('may have more than 999 members')
    expect((await one<{ n: string }>(`SELECT count(*) AS n FROM idt.person`)).n).toBe('0')
  })

  it('refuses a realm group that is nested deeper than it reads, and reads every level up to there; a group that contains itself is visited once', async () => {
    const chain = (levels: number) => {
      const names = Array.from({ length: levels }, (_, i) => `L${i + 1}`)
      const people = names.map(() => sub())
      return {
        people,
        kc: fakeKc({ users: [], roleGroups: { 'it-admin': ['L1'] }, children: Object.fromEntries(names.slice(0, -1).map((n, i) => [n, [names[i + 1]!]])), groups: Object.fromEntries(names.map((n, i) => [n, [people[i]!]])) }),
      }
    }
    const deepest = chain(8)
    expect((await gatherKeycloak(deepest.kc, [])).holders.get('it_admin')!.map((u) => u.id)).toEqual(deepest.people)
    await expect(gatherKeycloak(chain(9).kc, [])).rejects.toThrow('nested deeper than 8 levels')
    const loop = sub()
    expect((await gatherKeycloak(fakeKc({ users: [], roleGroups: { 'it-admin': ['Loop'] }, children: { Loop: ['Loop'] }, groups: { Loop: [loop] } }), [])).holders.get('it_admin')!.map((u) => u.id)).toEqual([loop])
  })

  it('a second run changes nothing: no row is touched, no grant is re-minted', async () => {
    const c = await seedCustomer()
    const seat = await legacy.seat({ unit: c.committee, name: 'Deputy', method: 'manual' })
    await legacy.history({ seat, sub: c.p.recalled, start: 'current_date - 60', end: 'current_date + 200', reason: 'recalled', createdAt: "now() - interval '5 days'" })
    const kc = kcFor(c)
    const snapshot = () =>
      one<Record<string, string>>(
        `SELECT (SELECT md5(string_agg(t::text, '' ORDER BY membership_id)) FROM idt.membership t) AS m,
                (SELECT md5(string_agg(t::text, '' ORDER BY tenure_id)) FROM idt.tenure t) AS t,
                (SELECT md5(string_agg(t::text, '' ORDER BY grant_id)) FROM idt.authz_grant t) AS g,
                (SELECT count(*)::text FROM idt.roster_change) AS rc, (SELECT count(*)::text FROM idt.person) AS p`,
      )
    const first = await run(kc)
    const before = await snapshot()
    const second = await run(kc)
    expect(second.state).toBe('verified')
    expect(await snapshot()).toEqual(before)
    // the report describes the data: both runs name the same differences
    expect(second.remapped).toEqual(first.remapped)
  })

  it('a Keycloak outage aborts the run: it is never read as "nobody is known"', async () => {
    const c = await seedCustomer()
    await expect(run(fakeKc({ users: accounts(c.p.el), fail: true }))).rejects.toThrow('Keycloak is down')
    expect((await one<{ n: string }>(`SELECT count(*) AS n FROM idt.person`)).n).toBe('0')
  })

  it('a dry run reports everything and writes nothing', async () => {
    const c = await seedCustomer()
    const r = await run(kcFor(c), { dryRun: true })
    expect(r.state).toBe('verified')
    expect(r.counts.memberships).toEqual({ legacy: 7, idt: 7 })
    for (const t of ['person', 'body', 'org_unit', 'seat', 'membership', 'tenure', 'authz_grant', 'roster_change']) {
      expect((await one<{ n: string }>(`SELECT count(*) AS n FROM idt.${t}`)).n, t).toBe('0')
    }
  })
})

describe('a later run follows the legacy roster (a run, then edits, then the flip)', () => {
  it('finds a membership again on a later day: the start day is capped to the day of the run, so it is not part of the key', async () => {
    const c = await seedCustomer()
    const later = sub()
    await legacy.member({ unit: c.committee, sub: later, type: 'elected', voting: true, termStart: 'current_date + 30' }) // a future start: capped to today
    const kc = fakeKc({ users: accounts(...Object.values(c.p).filter((s) => s !== c.p.gone), later), roles: { 'council-admin': [c.p.admin] } })
    expect((await run(kc)).state).toBe('verified')
    // the next day: the capped start of the first run is yesterday
    await rows(`UPDATE idt.membership SET valid_from = current_date - 1 WHERE person_id = (SELECT person_id FROM idt.person WHERE idp_subject = $1)`, [later])
    const again = await run(kc)
    expect(again.quarantined).toEqual([])
    expect(again.state).toBe('verified')
    expect((await one<{ n: string }>(`SELECT count(*) AS n FROM idt.membership m JOIN idt.person p ON p.person_id = m.person_id WHERE p.idp_subject = $1`, [later])).n).toBe('1')
  })

  it('a change made in the legacy roster after a run reaches the kernel model on the next run: voting flag, office, planned end, an assignment that was archived, a member that was removed and came back', async () => {
    const c = await seedCustomer()
    const kc = kcFor(c)
    expect((await run(kc)).state).toBe('verified')
    const grantOf = (s: string) =>
      one<{ n: string }>(`SELECT count(*) AS n FROM idt.authz_grant g JOIN idt.person p ON p.person_id = g.subject_person_id WHERE p.idp_subject = $1 AND g.source = 'membership_default' AND g.state = 'active'`, [s])

    // the legacy roster moves on: a voting flag is corrected, an office is renamed, a term is extended, a member is removed, an assignment is archived
    await getDb()`UPDATE org_unit_members SET voting = false WHERE user_keycloak_id = ${c.p.el}`
    await getDb()`UPDATE committee_roles SET name = 'Chair (renamed)', grace_period_days = 20 WHERE id = ${c.seats.chair}`
    await getDb()`UPDATE role_assignments SET end_date = end_date + 50 WHERE user_keycloak_id = ${c.p.chair}`
    await getDb()`DELETE FROM org_unit_members WHERE user_keycloak_id = ${c.p.vot}`
    await getDb()`DELETE FROM role_assignments WHERE user_keycloak_id = ${c.p.treas}`
    await legacy.history({ seat: c.seats.treas, sub: c.p.treas, start: 'current_date - 120', end: 'current_date - 3', reason: 'removed', createdAt: "now() - interval '1 day'" })
    const second = await run(kc)
    expect(second.quarantined).toEqual([])
    expect(second.state).toBe('verified')
    expect(second.verify.diffs).toEqual([])

    const el = await one<{ voting: boolean }>(`SELECT m.voting FROM idt.membership m JOIN idt.person p ON p.person_id = m.person_id WHERE p.idp_subject = $1`, [c.p.el])
    expect(el.voting).toBe(false)
    const seat = await one<{ title: string; grace_days: number }>(`SELECT title, grace_days FROM idt.seat WHERE app_seat_id = $1`, [c.seats.chair])
    expect(seat).toEqual({ title: 'Chair (renamed)', grace_days: 20 })
    // the removed member is ended at once, tagged, and loses the derived grant
    const gone = await one<{ live: boolean; codes: string[]; reason: string }>(
      `SELECT idt.is_live(m.valid_from, m.valid_until, m.ended_at) AS live, m.warning_codes AS codes, m.end_reason AS reason FROM idt.membership m JOIN idt.person p ON p.person_id = m.person_id WHERE p.idp_subject = $1`,
      [c.p.vot],
    )
    expect(gone).toEqual({ live: false, codes: ['backfill_orphan'], reason: 'data_correction' })
    expect((await grantOf(c.p.vot)).n).toBe('0')
    // the archived assignment closed the open tenure of the holder (no second one), the extended term moved the planned end
    expect(await kernelGetActiveAssignment(c.seats.treas)).toBeNull()
    expect((await one<{ n: string }>(`SELECT count(*) AS n FROM idt.tenure t JOIN idt.person p ON p.person_id = t.person_id WHERE p.idp_subject = $1`, [c.p.treas])).n).toBe('1')
    const chairEnd = await one<{ moved: boolean }>(`SELECT t.planned_end_on > current_date + 140 AS moved FROM idt.tenure t JOIN idt.person p ON p.person_id = t.person_id WHERE p.idp_subject = $1`, [c.p.chair])
    expect(chairEnd.moved).toBe(true)

    // the removed member comes back: the same row is open again, the tag is gone, the grant is derived again
    await legacy.member({ unit: c.committee, sub: c.p.vot, type: 'unelected', voting: true })
    const third = await run(kc)
    expect(third.state).toBe('verified')
    const back = await one<{ live: boolean; codes: string[] }>(
      `SELECT idt.is_live(m.valid_from, m.valid_until, m.ended_at) AS live, m.warning_codes AS codes FROM idt.membership m JOIN idt.person p ON p.person_id = m.person_id WHERE p.idp_subject = $1`,
      [c.p.vot],
    )
    expect(back).toEqual({ live: true, codes: [] })
    expect((await grantOf(c.p.vot)).n).toBe('1')
    expect((await one<{ n: string }>(`SELECT count(*) AS n FROM idt.membership m JOIN idt.person p ON p.person_id = m.person_id WHERE p.idp_subject = $1`, [c.p.vot])).n).toBe('1')
  })
})

describe('edits after a run that touch the same office or the same admin (a run, then a handover, a recall, an erasure, a lost admin role)', () => {
  /** What the assign route does to the legacy roster: the holder is archived with `reason`, the successor starts today. */
  async function handOver(c: Awaited<ReturnType<typeof seedCustomer>>, reason: 'removed' | 'recalled') {
    await getDb()`DELETE FROM role_assignments WHERE user_keycloak_id = ${c.p.chair}`
    await legacy.history({ seat: c.seats.chair, sub: c.p.chair, start: 'current_date - 60', end: 'current_date + 100', reason, createdAt: 'now()' })
  }

  it('an office that changes hands after a run: the predecessor is closed before the successor is opened, the run stays verified and a flip-time run too', async () => {
    const c = await seedCustomer()
    const kc = kcFor(c)
    expect((await run(kc)).state).toBe('verified')
    await handOver(c, 'removed')
    await legacy.assignment({ seat: c.seats.chair, sub: c.p.prev, start: 'current_date', end: 'current_date + 300' })
    for (const again of [1, 2]) {
      const r = await run(kc)
      expect(r.quarantined, `run ${again}`).toEqual([])
      expect(r.state, `run ${again}`).toBe('verified')
    }
    const holders = await rows<{ sub: string; open: boolean }>(
      `SELECT p.idp_subject AS sub, t.ended_on IS NULL AS open FROM idt.tenure t JOIN idt.person p ON p.person_id = t.person_id WHERE t.seat_id = (SELECT seat_id FROM idt.seat WHERE app_seat_id = $1) ORDER BY t.starts_on`,
      [c.seats.chair],
    )
    expect(holders).toEqual([{ sub: c.p.chair, open: false }, { sub: c.p.prev, open: true }])
    expect((await kernelGetActiveAssignment(c.seats.chair))?.user_keycloak_id).toBe(c.p.prev)
  })

  const chairTenures = (c: Awaited<ReturnType<typeof seedCustomer>>) =>
    rows<{ sub: string; starts: string; ended: string | null }>(
      `SELECT p.idp_subject AS sub, t.starts_on::text AS starts, t.ended_on::text AS ended FROM idt.tenure t JOIN idt.person p ON p.person_id = t.person_id WHERE t.seat_id = (SELECT seat_id FROM idt.seat WHERE app_seat_id = $1) ORDER BY t.starts_on, t.created_at`,
      [c.seats.chair],
    )

  it('a holder already CLOSED by an earlier run, whose successor then starts on the end day: the closed row moves to the day before, the run stays verified (recall, run, run, same-day successor)', async () => {
    const c = await seedCustomer()
    const kc = kcFor(c)
    expect((await run(kc)).state).toBe('verified')
    await handOver(c, 'recalled')
    expect((await run(kc)).state).toBe('verified') // the closed row is written: it ends today
    await legacy.assignment({ seat: c.seats.chair, sub: c.p.prev, start: 'current_date', end: 'current_date + 300' })
    for (const again of [1, 2]) {
      const r = await run(kc)
      expect(r.quarantined, `run ${again}`).toEqual([])
      expect(r.state, `run ${again}`).toBe('verified')
    }
    const t = await chairTenures(c)
    expect(t).toHaveLength(2)
    expect(t[0]).toMatchObject({ sub: c.p.chair })
    expect(t[0]!.ended).not.toBeNull()
    expect(t[1]).toMatchObject({ sub: c.p.prev, ended: null })
    expect(t[0]!.ended! < t[1]!.starts).toBe(true) // the predecessor ends the day BEFORE the successor starts
    expect((await one<{ n: string }>(`SELECT count(*) AS n FROM idt.roster_change WHERE basis_note = 'succession_day_shift'`)).n).toBe('1') // told once, not by every run
    expect((await kernelGetActiveAssignment(c.seats.chair))?.user_keycloak_id).toBe(c.p.prev)
  })

  it('an office vacated long ago (a history row), run, then a successor from the very day the holder ended: the closed row follows the day shift', async () => {
    const c = await seedCustomer()
    const kc = kcFor(c)
    await getDb()`DELETE FROM role_assignments WHERE user_keycloak_id = ${c.p.chair}`
    await legacy.history({ seat: c.seats.chair, sub: c.p.chair, start: 'current_date - 60', end: 'current_date - 10', reason: 'resigned', createdAt: "now() - interval '10 days'" })
    expect((await run(kc)).state).toBe('verified')
    await legacy.assignment({ seat: c.seats.chair, sub: c.p.prev, start: 'current_date - 10', end: 'current_date + 300' })
    for (const again of [1, 2]) {
      const r = await run(kc)
      expect(r.quarantined, `run ${again}`).toEqual([])
      expect(r.state, `run ${again}`).toBe('verified')
    }
    const t = await chairTenures(c)
    expect(t.map((x) => x.sub)).toEqual([c.p.chair, c.p.prev])
    expect(t[0]!.ended! < t[1]!.starts).toBe(true)
  })

  it('a holder erased in the legacy roster after a run: the open tenure is taken over by the shared placeholder and closed, not inserted a second time', async () => {
    const c = await seedCustomer()
    const kc = kcFor(c)
    expect((await run(kc)).state).toBe('verified')
    await getDb()`DELETE FROM role_assignments WHERE user_keycloak_id = ${c.p.chair}`
    await legacy.history({ seat: c.seats.chair, sub: null, start: 'current_date - 60', end: 'current_date + 100', reason: 'removed', createdAt: 'now()' })
    await legacy.assignment({ seat: c.seats.chair, sub: c.p.prev, start: 'current_date', end: 'current_date + 300' })
    const r = await run(kc)
    expect(r.quarantined).toEqual([])
    expect(r.state).toBe('verified')
    const t = await rows<{ erased: boolean; open: boolean }>(
      `SELECT p.account_state = 'erased' AS erased, t.ended_on IS NULL AS open FROM idt.tenure t JOIN idt.person p ON p.person_id = t.person_id WHERE t.seat_id = (SELECT seat_id FROM idt.seat WHERE app_seat_id = $1) ORDER BY t.starts_on`,
      [c.seats.chair],
    )
    expect(t).toEqual([{ erased: true, open: false }, { erased: false, open: true }])
    expect((await run(kc)).state).toBe('verified') // and again: nothing to do
  })

  it('a recall made after a run keeps the recalled note: the history reads recalled, the report does not claim a note that is not there', async () => {
    const c = await seedCustomer()
    const kc = kcFor(c)
    expect((await run(kc)).state).toBe('verified')
    await handOver(c, 'recalled')
    const r = await run(kc)
    expect(r.state).toBe('verified')
    expect(r.remapped.recalled).toBe(1)
    expect((await one<{ n: string }>(`SELECT count(*) AS n FROM idt.roster_change WHERE basis_note = 'recalled' AND basis_kind = 'paper'`)).n).toBe('1')
    expect((await kernelListHistory(c.committee)).find((x) => x.user_keycloak_id === c.p.chair)).toMatchObject({ ended_reason: 'recalled' })
    expect((await run(kc)).state).toBe('verified')
    expect((await one<{ n: string }>(`SELECT count(*) AS n FROM idt.roster_change WHERE basis_note = 'recalled'`)).n).toBe('1') // a third run adds nothing
  })

  it('an admin who lost the realm role after a run loses the grant on the next run (audited), and the run stays verified', async () => {
    const c = await seedCustomer()
    const roles = { 'council-admin': [c.p.admin, c.p.el], 'it-admin': [c.p.itAdmin] }
    const kc = fakeKc({ users: accounts(...Object.values(c.p).filter((s) => s !== c.p.gone)), roles })
    expect((await run(kc)).admins).toMatchObject({ council_admin: 2 })
    roles['council-admin'] = [c.p.admin]
    for (const again of [1, 2]) {
      const r = await run(kc)
      expect(r.state, `run ${again}`).toBe('verified')
      expect(r.admins).toMatchObject({ council_admin: 1 })
    }
    const g = await rows<{ sub: string; state: string; reason: string | null }>(
      `SELECT p.idp_subject AS sub, g.state, g.revoke_reason AS reason FROM idt.authz_grant g JOIN idt.person p ON p.person_id = g.subject_person_id WHERE g.source = 'migration' AND g.role_key = 'council_admin' ORDER BY p.idp_subject`,
    )
    expect(g.find((x) => x.sub === c.p.el)).toMatchObject({ state: 'revoked' })
    expect(g.find((x) => x.sub === c.p.admin)).toMatchObject({ state: 'active' })
    const elPerson = (await one<{ id: string }>(`SELECT person_id::text AS id FROM idt.person WHERE idp_subject = $1`, [c.p.el])).id
    const audits = (await getDb()`SELECT user_id, new_value FROM audit_log WHERE field = 'admin.revoke' AND new_value LIKE ${`%:${elPerson}:%`}`) as unknown as { user_id: string; new_value: string }[]
    expect(audits).toHaveLength(1) // the second run revokes nothing again
    expect(audits[0]).toMatchObject({ user_id: ACTOR, new_value: expect.stringMatching(/:council_admin:migration_revoked$/) })
  })

  it('the last council admin is never taken away by a run: the grant stays, the run is blocked with a named code', async () => {
    const c = await seedCustomer()
    const roles = { 'council-admin': [c.p.admin], 'it-admin': [c.p.itAdmin] }
    const kc = fakeKc({ users: accounts(...Object.values(c.p).filter((s) => s !== c.p.gone)), roles })
    expect((await run(kc)).state).toBe('verified')
    roles['council-admin'] = []
    const r = await run(kc)
    expect(r.state).toBe('blocked')
    expect(r.quarantined).toEqual([expect.objectContaining({ table: 'authz_grant', code: 'last_council_admin' })])
    expect((await one<{ n: string }>(`SELECT count(*) AS n FROM idt.authz_grant WHERE role_key = 'council_admin' AND source = 'migration' AND state = 'active'`)).n).toBe('1')
  })
})

describe('an assignment that vanished from the legacy roster without a history row never blocks its successor', () => {
  const vanish = (s: string) => getDb()`DELETE FROM role_assignments WHERE user_keycloak_id = ${s}`

  it('the successor starts on the day of the run: the vanished holder ends the day before it', async () => {
    const c = await seedCustomer()
    const kc = kcFor(c)
    expect((await run(kc)).state).toBe('verified')
    await vanish(c.p.chair)
    await legacy.assignment({ seat: c.seats.chair, sub: c.p.prev, start: 'current_date', end: 'current_date + 300' })
    await settles(kc)
    expect(await tenuresOf(c.seats.chair)).toEqual([
      { sub: c.p.chair, starts: await day(-60), ended: await day(-1), codes: ['backfill_orphan'] },
      { sub: c.p.prev, starts: await day(0), ended: null, codes: [] },
    ])
    expect((await kernelGetActiveAssignment(c.seats.chair))?.user_keycloak_id).toBe(c.p.prev)
  })

  it('the successor starts in the future: the vanished holder still ends at once, not the day before that start', async () => {
    const c = await seedCustomer()
    const kc = kcFor(c)
    expect((await run(kc)).state).toBe('verified')
    await vanish(c.p.chair)
    await legacy.assignment({ seat: c.seats.chair, sub: c.p.prev, start: 'current_date + 10', end: 'current_date + 300' })
    await settles(kc)
    expect((await tenuresOf(c.seats.chair)).map((t) => [t.sub, t.ended])).toEqual([[c.p.chair, await day(0)], [c.p.prev, null]])
    expect(await kernelGetActiveAssignment(c.seats.chair)).toBeNull()
  })

  it('a run between the two has already ended the vanished holder on that very day: the end moves to the day before', async () => {
    const c = await seedCustomer()
    const kc = kcFor(c)
    expect((await run(kc)).state).toBe('verified')
    await vanish(c.p.chair)
    expect((await run(kc)).state).toBe('verified') // the orphan ends today
    await legacy.assignment({ seat: c.seats.chair, sub: c.p.prev, start: 'current_date - 2', end: 'current_date + 300' })
    await settles(kc)
    expect((await tenuresOf(c.seats.chair)).map((t) => [t.sub, t.ended])).toEqual([[c.p.chair, await day(-3)], [c.p.prev, null]])
  })

  it('the successor starts on or before the day the vanished holder started: the row is withdrawn (parked as the kernel does it), told in a note and shown in no history', async () => {
    for (const before of [0, 5]) {
      customerId = (await resetRosterWorld()).customerId
      const c = await seedCustomer()
      const kc = kcFor(c)
      const seat = await legacy.seat({ unit: c.committee, name: 'Short', method: 'manual' })
      await legacy.assignment({ seat, sub: c.p.chair, start: 'current_date', end: 'current_date + 300' })
      expect((await run(kc)).state).toBe('verified')
      await getDb()`DELETE FROM role_assignments WHERE role_id = ${seat}`
      await legacy.assignment({ seat, sub: c.p.prev, start: `current_date - ${before}`, end: 'current_date + 300' })
      await settles(kc)
      const t = await tenuresOf(seat)
      expect(t).toHaveLength(2)
      expect(t[0]).toMatchObject({ sub: c.p.chair, codes: ['backfill_orphan'] })
      expect(t[0]!.starts < '1911-01-01').toBe(true)
      expect(t[1]).toMatchObject({ sub: c.p.prev, starts: await day(-before), ended: null, codes: [] })
      expect((await kernelListHistory(c.committee)).filter((h) => h.role_id === seat)).toEqual([])
      const note = await one<{ before: { startsOn: string } }>(`SELECT before FROM idt.roster_change WHERE basis_note = 'assignment_withdrawn'`)
      expect(note.before.startsOn).toBe(await day(0))
    }
  })

  it('the same assignment is back as a history row: the row is counted again with the end the history gives it', async () => {
    const c = await seedCustomer()
    const kc = kcFor(c)
    expect((await run(kc)).state).toBe('verified')
    await vanish(c.p.chair)
    expect((await run(kc)).state).toBe('verified')
    await legacy.history({ seat: c.seats.chair, sub: c.p.chair, start: 'current_date - 60', end: 'current_date + 100', reason: 'recalled', createdAt: 'now()' })
    await settles(kc)
    expect(await tenuresOf(c.seats.chair)).toEqual([{ sub: c.p.chair, starts: await day(-60), ended: await day(0), codes: [] }])
    expect((await kernelListHistory(c.committee)).find((h) => h.user_keycloak_id === c.p.chair)).toMatchObject({ ended_reason: 'recalled' })
  })

  it('a holder erased while the committee was blocked for another reason: once that is solved the row goes to the placeholder and the run is verified, whether or not the blocked run has blanked the person', async () => {
    for (const known of [true, false]) {
      customerId = (await resetRosterWorld()).customerId
      const c = await seedCustomer()
      let kc = kcFor(c)
      expect((await run(kc)).state).toBe('verified')
      // the chair is erased in the legacy roster, and at the same time another office has two live holders, which blocks the committee
      await vanish(c.p.chair)
      await legacy.history({ seat: c.seats.chair, sub: null, start: 'current_date - 60', end: 'current_date + 100', reason: 'removed', createdAt: 'now()' })
      const clash = await legacy.assignment({ seat: c.seats.treas, sub: c.p.prev, start: 'current_date - 30', end: 'current_date + 100' })
      if (!known) kc = fakeKc({ users: accounts(...Object.values(c.p).filter((s) => s !== c.p.gone && s !== c.p.chair)), roles: { 'council-admin': [c.p.admin], 'it-admin': [c.p.itAdmin] } })
      expect(await run(kc)).toMatchObject({ state: 'blocked', erasedPersons: known ? 0 : 1 })
      await getDb()`DELETE FROM role_assignments WHERE id = ${clash}`
      await legacy.assignment({ seat: c.seats.chair, sub: c.p.prev, start: 'current_date', end: 'current_date + 300' })
      await settles(kc)
      expect((await tenuresOf(c.seats.chair)).map((t) => [t.sub, t.codes])).toEqual([[null, []], [c.p.prev, []]])
    }
  })
})

describe('a successor that was recorded late, and an office given twice to one person from the same day', () => {
  const archive = async (seat: string, s: string, start: string, end = 'current_date + 100', reason: 'removed' | 'recalled' = 'removed', createdAt = 'now()') => {
    await getDb()`DELETE FROM role_assignments WHERE user_keycloak_id = ${s} AND role_id = ${seat}`
    return legacy.history({ seat, sub: s, start, end, reason, createdAt })
  }

  for (const runs of [0, 1]) {
    it(`the successor starts before the day the predecessor was archived: the predecessor ends the day before, with one note, and the run counts it (${runs === 0 ? 'first run' : 'runs in between'})`, async () => {
      const c = await seedCustomer()
      const kc = kcFor(c)
      const states: string[] = []
      for (let i = 0; i < runs; i++) states.push((await run(kc)).state)
      await archive(c.seats.chair, c.p.chair, 'current_date - 60')
      for (let i = 0; i < runs; i++) states.push((await run(kc)).state) // closed today by this run, the successor is recorded afterwards
      expect(states).toEqual(Array(2 * runs).fill('verified'))
      await legacy.assignment({ seat: c.seats.chair, sub: c.p.prev, start: 'current_date - 3', end: 'current_date + 300' })
      const r = await settles(kc)
      expect(r.remapped).toMatchObject({ lateSuccessions: 1, successionShifts: 0 })
      expect((await tenuresOf(c.seats.chair)).map((t) => [t.sub, t.ended, t.codes])).toEqual([[c.p.chair, await day(-4), []], [c.p.prev, null, []]])
      const notes = await rows<{ after: { endedOn: string }; before: { endedOn: string } }>(`SELECT before, after FROM idt.roster_change WHERE basis_note = 'succession_day_shift'`)
      expect(notes).toEqual([{ before: { endedOn: await day(0) }, after: { endedOn: await day(-4) } }])
    })
  }

  it('the late successor is corrected afterwards: the predecessor gets its own end back', async () => {
    const c = await seedCustomer()
    const kc = kcFor(c)
    await archive(c.seats.chair, c.p.chair, 'current_date - 60', 'current_date + 100', 'removed', "now() - interval '2 days'")
    const late = await legacy.assignment({ seat: c.seats.chair, sub: c.p.prev, start: 'current_date - 10', end: 'current_date + 300' })
    await settles(kc)
    await getDb()`DELETE FROM role_assignments WHERE id = ${late}`
    await legacy.assignment({ seat: c.seats.chair, sub: c.p.prev, start: 'current_date', end: 'current_date + 300' })
    await settles(kc)
    const t = await tenuresOf(c.seats.chair)
    expect(t.filter((x) => x.codes.length === 0).map((x) => [x.sub, x.starts, x.ended])).toEqual([[c.p.chair, await day(-60), await day(-2)], [c.p.prev, await day(0), null]])
  })

  it('a successor that starts on or before the first day of the predecessor: blocked, the row of the predecessor is named with a code', async () => {
    const c = await seedCustomer()
    const id = await archive(c.seats.chair, c.p.chair, 'current_date - 10')
    await legacy.assignment({ seat: c.seats.chair, sub: c.p.prev, start: 'current_date - 20', end: 'current_date + 300' })
    const r = await settles(kcFor(c))
    expect(r.superseded).toEqual([{ table: 'role_assignment_history', id, code: 'successor_starts_first' }])
    expect(r.remapped.superseded).toBe(1)
    expect(r.counts['tenures.superseded']).toEqual({ legacy: 1, idt: 1 })
    expect(await officeRows(c.seats.chair)).toEqual([[c.p.chair, true, ['backfill_superseded']], [c.p.prev, false, []]])
    expect(await parkedNotes()).toEqual([{ record: id, startsOn: await day(-10), endedOn: await day(0), plannedEndOn: await day(100) }])
  })

  it('a correction with the same start day (another person): preview and run count the row; the legacy history shows it, the kernel history does not (a named difference)', async () => {
    const c = await seedCustomer()
    const id = await archive(c.seats.chair, c.p.chair, 'current_date - 30')
    await legacy.assignment({ seat: c.seats.chair, sub: c.p.prev, start: 'current_date - 30', end: 'current_date + 300' })
    const kc = kcFor(c)
    const preview = await run(kc, { dryRun: true })
    expect([preview.state, preview.remapped.superseded]).toEqual(['verified', 1])
    expect(preview.superseded).toEqual([{ table: 'role_assignment_history', id, code: 'same_day_restart' }])
    await settles(kc)
    expect((await listHistory(c.committee)).filter((x) => x.role_id === c.seats.chair).map((x) => x.user_keycloak_id)).toEqual([c.p.chair])
    const [grants] = await rows<{ n: string }>(`SELECT count(*) AS n FROM idt.authz_grant g JOIN idt.tenure t ON t.tenure_id = g.origin_tenure_id WHERE 'backfill_superseded' = ANY(t.warning_codes) AND g.state IN ('scheduled', 'active')`)
    expect(Number(grants!.n)).toBe(0)
    expect((await kernelListHistory(c.committee, { db: getDb(), customerId })).filter((x) => x.user_keycloak_id === c.p.chair)).toEqual([])
    expect((await kernelGetActiveAssignment(c.seats.chair, { db: getDb(), customerId }))?.user_keycloak_id).toBe(c.p.prev)
  })

  it('a correction made after a run had written the first holder: the written row moves into the parked window, and the model equals a fresh backfill', async () => {
    const c = await seedCustomer()
    const kc = kcFor(c)
    const live = await legacy.assignment({ seat: c.seats.sec, sub: c.p.chair, start: 'current_date - 30', end: 'current_date + 300' })
    await settles(kc)
    await getDb()`DELETE FROM role_assignments WHERE id = ${live}`
    const id = await legacy.history({ seat: c.seats.sec, sub: c.p.chair, start: 'current_date - 30', end: 'current_date + 300', reason: 'removed', createdAt: 'now()' })
    await legacy.assignment({ seat: c.seats.sec, sub: c.p.prev, start: 'current_date - 30', end: 'current_date + 300' })
    const r = await settles(kc)
    expect(r.superseded.map((x) => x.id)).toEqual([id])
    const incremental = await officeRows(c.seats.sec)
    expect(incremental).toEqual([[c.p.chair, true, ['backfill_superseded']], [c.p.prev, false, []]])
    await resetKernelModel()
    await settles(kc)
    expect(await officeRows(c.seats.sec)).toEqual(incremental)
  })

  it('an office revoked and given again to the same person from the same day: the revoked row is parked, the live one is held', async () => {
    const c = await seedCustomer()
    const id = await archive(c.seats.chair, c.p.chair, 'current_date - 60', 'current_date + 100', 'recalled')
    await legacy.assignment({ seat: c.seats.chair, sub: c.p.chair, start: 'current_date - 60', end: 'current_date + 300' })
    const r = await settles(kcFor(c))
    expect(r.superseded).toEqual([{ table: 'role_assignment_history', id, code: 'same_day_restart' }])
    expect(await officeRows(c.seats.chair)).toEqual([[c.p.chair, true, ['backfill_superseded']], [c.p.chair, false, []]])
  })

  it('and the same two rows after a run had written the first one; when the second is taken back, the parked row is left as an orphan', async () => {
    const c = await seedCustomer()
    const kc = kcFor(c)
    expect((await run(kc)).state).toBe('verified')
    await archive(c.seats.chair, c.p.chair, 'current_date - 60')
    await legacy.assignment({ seat: c.seats.chair, sub: c.p.chair, start: 'current_date - 60', end: 'current_date + 300' })
    expect((await settles(kc)).remapped.superseded).toBe(1)
    await getDb()`DELETE FROM role_assignments WHERE role_id = ${c.seats.chair}`
    expect((await settles(kc)).remapped.superseded).toBe(0)
    expect((await officeRows(c.seats.chair)).filter(([, parked]) => parked).map(([, , codes]) => [...codes].sort())).toEqual([['backfill_orphan', 'backfill_superseded']])
  })

  it('a parked row whose holder was erased since goes to the placeholder person', async () => {
    const c = await seedCustomer()
    await archive(c.seats.sec, c.p.outsider, 'current_date - 30')
    await legacy.assignment({ seat: c.seats.sec, sub: c.p.prev, start: 'current_date - 30', end: 'current_date + 300' })
    await settles(kcFor(c))
    await getDb()`UPDATE role_assignment_history SET user_keycloak_id = NULL WHERE user_keycloak_id = ${c.p.outsider}`
    await settles(fakeKc({ users: accounts(...Object.values(c.p).filter((x) => x !== c.p.gone && x !== c.p.outsider)), roles: { 'council-admin': [c.p.admin], 'it-admin': [c.p.itAdmin] } }))
    expect((await officeRows(c.seats.sec)).map(([s, parked]) => [s, parked])).toEqual([[null, true], [c.p.prev, false]])
  })

  it('a conflict among rows of the live table still blocks', async () => {
    const c = await seedCustomer()
    const id = await legacy.assignment({ seat: c.seats.sec, sub: c.p.chair, start: 'current_date - 30', end: 'current_date - 30', status: 'vacated' })
    await legacy.assignment({ seat: c.seats.sec, sub: c.p.prev, start: 'current_date - 30', end: 'current_date + 300' })
    const r = await run(kcFor(c))
    expect(r.state).toBe('blocked')
    expect(r.superseded).toEqual([])
    expect(r.quarantined).toEqual([{ table: 'role_assignments', id, code: 'same_day_restart' }])
  })
})

describe('a person erased in the legacy roster after a run does not keep name and address', () => {
  type Person = { state: string; display_name: string | null; email: string | null; sub: string | null }
  const byId = (id: string) => one<Person>(`SELECT account_state AS state, display_name, email, idp_subject AS sub FROM idt.person WHERE person_id = $1`, [id])
  const idOf = async (s: string) => (await one<{ id: string }>(`SELECT person_id::text AS id FROM idt.person WHERE idp_subject = $1`, [s])).id
  /** What the erasure leaves of somebody in the legacy roster: nothing but a history row without a subject. */
  async function eraseInLegacy(s: string) {
    await getDb()`INSERT INTO role_assignment_history (role_id, user_keycloak_id, start_date, end_date, ended_reason)
      SELECT role_id, NULL, start_date, current_date, 'removed' FROM role_assignments WHERE user_keycloak_id = ${s}`
    await getDb()`UPDATE role_assignment_history SET user_keycloak_id = NULL WHERE user_keycloak_id = ${s}`
    await getDb()`DELETE FROM org_unit_members WHERE user_keycloak_id = ${s}`
    await getDb()`DELETE FROM role_assignments WHERE user_keycloak_id = ${s}`
  }
  const keycloakWithout = (c: Awaited<ReturnType<typeof seedCustomer>>, ...forgotten: string[]) =>
    fakeKc({ users: accounts(...Object.values(c.p).filter((s) => s !== c.p.gone && !forgotten.includes(s))), roles: { 'council-admin': [c.p.admin], 'it-admin': [c.p.itAdmin] } })
  const BLANK = { state: 'erased', display_name: null, email: null, sub: null }

  it('a member and an office holder are blanked in the same run, audited by id, reported; a third run writes nothing', async () => {
    const c = await seedCustomer()
    await legacy.member({ unit: c.committee, sub: c.p.chair, type: 'elected', voting: true })
    expect((await run(kcFor(c))).state).toBe('verified')
    const [member, holder] = [await idOf(c.p.el), await idOf(c.p.chair)]
    await eraseInLegacy(c.p.el)
    await eraseInLegacy(c.p.chair)
    const kc = keycloakWithout(c, c.p.el, c.p.chair)
    const r = await run(kc)
    expect(r.quarantined).toEqual([])
    expect(r.verify.diffs).toEqual([])
    expect(r.state).toBe('verified')
    expect(r.erasedPersons).toBe(2)
    expect(await byId(member)).toEqual(BLANK)
    expect(await byId(holder)).toEqual(BLANK)
    expect((await one<{ n: string }>(`SELECT count(*) AS n FROM idt.authz_grant WHERE subject_person_id = ANY($1::uuid[]) AND state IN ('active', 'scheduled')`, [[member, holder]])).n).toBe('0')
    const audits = (await getDb()`SELECT user_id, new_value FROM audit_log WHERE field = 'person.erase' ORDER BY id DESC LIMIT 2`) as unknown as { user_id: string; new_value: string }[]
    expect(audits.map((a) => a.new_value).sort()).toEqual([member, holder].map((id) => `${r.administrationBodyId}:${id}:migration`).sort())
    expect((await settles(kc)).erasedPersons).toBe(0)
  })

  it('an office holder who was never a member is blanked too, although the placeholder has taken over every row', async () => {
    const c = await seedCustomer()
    expect((await run(kcFor(c))).state).toBe('verified')
    const holder = await idOf(c.p.chair)
    await eraseInLegacy(c.p.chair)
    expect((await run(keycloakWithout(c, c.p.chair))).erasedPersons).toBe(1)
    expect(await byId(holder)).toEqual(BLANK)
  })

  it('never a person Keycloak still knows', async () => {
    const c = await seedCustomer()
    const kc = kcFor(c)
    expect((await run(kc)).state).toBe('verified')
    const id = await idOf(c.p.el)
    await eraseInLegacy(c.p.el)
    expect((await run(kc)).erasedPersons).toBe(0)
    expect(await byId(id)).toMatchObject({ state: 'active', sub: c.p.el })
  })

  it('never a person who is still named in one of the legacy tables, be it only in the history', async () => {
    const c = await seedCustomer()
    const seat = await legacy.seat({ unit: c.committee, name: 'Past', method: 'manual' })
    await legacy.history({ seat, sub: c.p.el, start: 'current_date - 300', end: 'current_date - 250' })
    expect((await run(kcFor(c))).state).toBe('verified')
    const id = await idOf(c.p.el)
    await getDb()`DELETE FROM org_unit_members WHERE user_keycloak_id = ${c.p.el}`
    const r = await run(keycloakWithout(c, c.p.el))
    expect(r.erasedPersons).toBe(0)
    expect(await byId(id)).toMatchObject({ state: 'disabled', display_name: 'unknown_member', sub: c.p.el })
  })

  it('never the holder of an admin grant: the last council admin whom Keycloak no longer knows keeps the person, the run is blocked', async () => {
    const c = await seedCustomer()
    expect((await run(kcFor(c))).state).toBe('verified')
    const id = await idOf(c.p.admin)
    const r = await run(fakeKc({ users: accounts(...Object.values(c.p).filter((s) => s !== c.p.gone && s !== c.p.admin)), roles: { 'it-admin': [c.p.itAdmin] } }))
    expect(r.quarantined).toEqual([expect.objectContaining({ code: 'last_council_admin' })])
    expect(r.erasedPersons).toBe(0)
    expect(await byId(id)).toMatchObject({ state: 'active', sub: c.p.admin })
  })

  it('never a person the backfill did not create, and never one with a row that is not from the backfill', async () => {
    const c = await seedCustomer()
    // made by another writer before the first run: the backfill finds the person and never becomes its creator
    const other = await kernelWrite((tx) => systemWriter(tx).ensurePerson(c.p.vot, { name: 'Other', email: 'other@example.org' }))
    expect((await run(kcFor(c))).state).toBe('verified')
    const kept: Record<string, string> = { other, membership: await idOf(c.p.el), grant: await idOf(c.p.helper), preference: await idOf(c.p.emp), ledger: await idOf(c.p.treas) }
    const control = await idOf(c.p.plain)
    await inKernel(getDb(), customerId, async (tx) => {
      const unit = (await tx`SELECT org_unit_id, body_id FROM idt.org_unit WHERE app_unit_id = ${c.council}`) as unknown as { org_unit_id: string; body_id: string }[]
      const [{ org_unit_id, body_id }] = unit as [{ org_unit_id: string; body_id: string }]
      await tx`INSERT INTO idt.membership (customer_id, body_id, org_unit_id, person_id, participation_kind, voting, valid_from, source, created_by_kind, updated_by_kind)
               VALUES (idt.current_customer_id(), ${body_id}, ${org_unit_id}, ${kept.membership!}, 'elected_member', true, current_date, 'admin', 'system', 'system')`
      await tx`INSERT INTO idt.authz_grant (grant_id, customer_id, body_id, subject_person_id, grant_kind, role_key, resource_kind, resource_id, valid_from, granter_kind, source, state, created_by_kind, updated_by_kind)
               VALUES (uuidv7(), idt.current_customer_id(), ${body_id}, ${kept.grant!}, 'role', 'chair', 'org_unit', ${org_unit_id}, now(), 'system', 'customer_admin', 'active', 'system', 'system')`
      await tx`INSERT INTO idt.preference (person_id, customer_id, created_by_kind, updated_by_kind) VALUES (${kept.preference!}, idt.current_customer_id(), 'system', 'system')`
      await tx`INSERT INTO idt.roster_change (customer_id, body_id, kind, person_id, basis_note, actor_kind, actor_id) VALUES (idt.current_customer_id(), ${body_id}, 'note', ${kept.ledger!}, 'by hand', 'operator', uuidv7())`
    })
    const erased = [c.p.vot, c.p.el, c.p.helper, c.p.emp, c.p.treas, c.p.plain]
    for (const s of erased) await eraseInLegacy(s)
    const r = await run(keycloakWithout(c, ...erased))
    expect(r.erasedPersons).toBe(1) // only the one without any such row: the control of this test
    expect(await byId(control)).toEqual(BLANK)
    for (const [k, id] of Object.entries(kept)) expect((await byId(id)).sub, k).not.toBeNull()
  })

  it('the flip after such an erasure: the blanked person is part of the state the flip leaves, so a rollback right after it is clean', async () => {
    const c = await seedCustomer()
    const deps = (kc: ReturnType<typeof fakeKc>) => ({ kc, actorId: ACTOR, projectionKc: realmKc().kc })
    expect((await runCutover(deps(kcFor(c)))).result).toBe('ok')
    const id = await idOf(c.p.el)
    await eraseInLegacy(c.p.el)
    const kc = keycloakWithout(c, c.p.el)
    expect((await flipCutover(deps(kc))).result).toBe('ok')
    expect(await byId(id)).toEqual(BLANK)
    expect((await rollbackCutover(deps(kc))).result).toBe('ok')
    expect((await flipCutover(deps(kc))).result).toBe('ok')
  })
})

describe('an account that is disabled in Keycloak (a later run follows Keycloak)', () => {
  type Account = { display_name: string; email: string; state: string }
  const personOf = (s: string) => one<Account>(`SELECT display_name, email, account_state AS state FROM idt.person WHERE idp_subject = $1`, [s])
  const adminGrantsOf = async (s: string) => Number((await one<{ n: string }>(`SELECT count(*) AS n FROM idt.authz_grant g JOIN idt.person p ON p.person_id = g.subject_person_id WHERE p.idp_subject = $1 AND g.source = 'migration' AND g.state = 'active'`, [s])).n)
  /** Keycloak as it stands: `off` are disabled accounts, `forgotten` ones it no longer knows; everybody holds the roles given. */
  const keycloak = (c: Awaited<ReturnType<typeof seedCustomer>>, o: { off?: string[]; forgotten?: string[]; councilAdmins?: string[]; more?: string[] } = {}) =>
    fakeKc({
      users: [...Object.values(c.p), ...(o.more ?? [])].filter((s) => s !== c.p.gone && !o.forgotten?.includes(s)).map((id) => ({ id, enabled: !o.off?.includes(id) })),
      roles: { 'council-admin': o.councilAdmins ?? [c.p.admin], 'it-admin': [c.p.itAdmin] },
    })

  it('becomes a disabled person with name and address, gets no admin grant, is counted, and the run is verified and idempotent', async () => {
    const c = await seedCustomer()
    const kc = keycloak(c, { off: [c.p.el, c.p.outsider], councilAdmins: [c.p.admin, c.p.outsider] })
    const r = await run(kc)
    expect(r.verify.diffs).toEqual([])
    expect(r.state).toBe('verified')
    expect(await personOf(c.p.el)).toMatchObject({ state: 'disabled', email: `${c.p.el.slice(0, 8)}@example.org` })
    expect((await personOf(c.p.el)).display_name).not.toBe('unknown_member')
    expect(await personOf(c.p.outsider)).toMatchObject({ state: 'disabled' })
    expect(await adminGrantsOf(c.p.outsider)).toBe(0)
    expect(r.admins.council_admin).toBe(1)
    expect(r.disabledAdmins).toMatchObject({ council_admin: 1, it_admin: 0 })
    expect(r.remapped.disabledAccounts).toBe(2)
    expect(r.remapped.noKcUser).toBe(1)
    expect(r.counts['admin_grants.council_admin']).toEqual({ legacy: 1, idt: 1 })
    expect(r.adminSubjects).not.toContain(c.p.outsider) // never projected: the projection would take the role from the account while Keycloak is the truth
    const again = await run(kc)
    expect(again.state).toBe('verified')
    expect(again.remapped).toEqual(r.remapped)
  })

  it('after a run: disabled, enabled again, deleted, known again; the person, the name and the admin grant follow each time', async () => {
    const c = await seedCustomer()
    const councilAdmins = [c.p.admin, c.p.el]
    expect((await run(keycloak(c, { councilAdmins }))).state).toBe('verified')
    expect(await personOf(c.p.el)).toMatchObject({ state: 'active' })
    expect(await adminGrantsOf(c.p.el)).toBe(1)

    let r = await run(keycloak(c, { councilAdmins, off: [c.p.el] }))
    expect(r.verify.diffs).toEqual([])
    expect(r.state).toBe('verified')
    expect(await personOf(c.p.el)).toMatchObject({ state: 'disabled', email: `${c.p.el.slice(0, 8)}@example.org` })
    expect(await adminGrantsOf(c.p.el)).toBe(0)
    const id = (await one<{ id: string }>(`SELECT person_id::text AS id FROM idt.person WHERE idp_subject = $1`, [c.p.el])).id
    expect((await getDb()`SELECT 1 FROM audit_log WHERE field = 'admin.revoke' AND new_value LIKE ${`%:${id}:council_admin:migration_revoked`}`).length).toBe(1)

    r = await run(keycloak(c, { councilAdmins }))
    expect(r.state).toBe('verified')
    expect(await personOf(c.p.el)).toMatchObject({ state: 'active' })
    expect(await adminGrantsOf(c.p.el)).toBe(1)

    r = await run(keycloak(c, { forgotten: [c.p.el] }))
    expect(r.state).toBe('verified')
    expect(r.remapped.noKcUser).toBe(2)
    const gone = await personOf(c.p.el)
    expect(gone).toMatchObject({ state: 'disabled', display_name: 'unknown_member' })
    expect(gone.email).toMatch(/^noemail\+[a-z0-9]+@invalid\.example$/)
    expect(await adminGrantsOf(c.p.el)).toBe(0)

    r = await run(keycloak(c, { councilAdmins }))
    expect(r.state).toBe('verified')
    const back = await personOf(c.p.el)
    expect(back).toMatchObject({ state: 'active', email: `${c.p.el.slice(0, 8)}@example.org` })
    expect(back.display_name).not.toBe('unknown_member')
    expect(await adminGrantsOf(c.p.el)).toBe(1)
    expect((await one<{ n: string }>(`SELECT count(*) AS n FROM idt.person WHERE idp_subject = $1`, [c.p.el])).n).toBe('1')
  })

  it('the last council admin whose account is disabled or deleted later keeps the person and the grant: the run is blocked and says so', async () => {
    const c = await seedCustomer()
    expect((await run(keycloak(c))).state).toBe('verified')
    for (const change of [{ off: [c.p.admin] }, { forgotten: [c.p.admin], councilAdmins: [] }]) {
      const r = await run(keycloak(c, change))
      expect(r.state).toBe('blocked')
      expect(r.quarantined).toEqual([expect.objectContaining({ table: 'authz_grant', code: 'last_council_admin' })])
      expect(await personOf(c.p.admin)).toMatchObject({ state: 'active' })
      expect(await adminGrantsOf(c.p.admin)).toBe(1)
    }
  })

  it('the council admins change hands at once (the old one disabled, a new one enabled): the new one is granted first, so the old one can go', async () => {
    const c = await seedCustomer()
    expect((await run(keycloak(c))).state).toBe('verified')
    const r = await run(keycloak(c, { off: [c.p.admin], councilAdmins: [c.p.admin, c.p.el] }))
    expect(r.quarantined).toEqual([])
    expect(r.state).toBe('verified')
    expect(await personOf(c.p.admin)).toMatchObject({ state: 'disabled' })
    expect(await adminGrantsOf(c.p.el)).toBe(1)
  })
})

describe('the catalogue must be there first (a customer whose catalogue sync has not run has no role rows)', () => {
  it('refuses a customer without the role rows, with a code that names them, before anything is written', async () => {
    const adminUrl = process.env.DATABASE_URL!
    const t = await createThrowawayDb('u7cat', adminUrl)
    try {
      await applyKernelChain(t.owner)
      const cust = requireTenant().id
      const err = await runBackfill({ kc: fakeKc({ users: [] }), actorId: ACTOR, kernel: { db: t.owner, customerId: cust } }).catch((e: unknown) => e)
      expect(err).toBeInstanceOf(RosterPreconditionError)
      expect(err).toMatchObject({ code: 'catalogue_not_synced' })
      expect((err as RosterPreconditionError).missing).toEqual(expect.arrayContaining(['member', 'helper', 'council_admin']))
      expect(((await t.owner`SELECT count(*)::int AS n FROM idt.person`) as unknown as { n: number }[])[0]!.n).toBe(0)
    } finally {
      await t.drop()
    }
  }, 60_000)
})
