// The erasure with the roster in the kernel model (user management, U13): the person is blanked in idt, the frozen
// legacy tables are scrubbed, the elected memberships stay as records without a subject. The hook's transaction runs
// as a role that Row Level Security binds (NOSUPERUSER NOBYPASSRLS), as the app role's reads and writes of idt are.
import { randomBytes, randomUUID } from 'node:crypto'
import type { Sql } from '@gremion/db'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { runWithRequestStore } from '$lib/rights/request-store'
import { getDb } from '$lib/server/db'
import { resetRolloutCacheForTest } from '$lib/server/rollout'
import { runBackfill } from '$lib/server/roster/backfill'
import { kernelWrite, systemWriter } from '$lib/server/roster/system-writer'
import { clearLegacyRoster, fakeKc, legacy, resetRosterWorld } from '$lib/server/roster/testing/backfill-world'
import { kernelErasureHook } from './kernel-hook'
import { defaultErasureDeps, startErasure, tenantHoldsSubjectData } from './service'

process.env.AUTH_SECRET ??= 'integration-test-auth-secret'

const NIL = '00000000-0000-0000-0000-000000000000'
const ROLE = `erasure_test_app_${randomBytes(6).toString('hex')}`

let customerId: string

/** The tenant pool, with every transaction of the code under test switched to the restricted role. */
const hookDb = (): Sql => {
  const pool = getDb()
  return new Proxy(pool, {
    get: (target, property) =>
      property === 'begin'
        ? (fn: (tx: unknown) => Promise<unknown>) =>
            target.begin(async (tx) => {
              await tx.unsafe(`SET LOCAL ROLE ${ROLE}`)
              return fn(tx)
            })
        : Reflect.get(target, property),
  })
}

/** The grants of the app role on the kernel model (SELECT, INSERT, UPDATE; never DELETE) and on the app's own tables. */
async function grantAppRole() {
  const sql = getDb()
  await sql.unsafe(`
    GRANT USAGE ON SCHEMA public, idt TO ${ROLE};
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${ROLE};
    GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO ${ROLE};
    GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA idt TO ${ROLE};
  `)
}

beforeAll(async () => {
  const sql = getDb()
  await sql.unsafe(`CREATE ROLE ${ROLE} NOLOGIN NOSUPERUSER NOBYPASSRLS`)
}, 120_000)

beforeEach(async () => {
  customerId = (await resetRosterWorld()).customerId
  await grantAppRole()
  const sql = getDb()
  await sql`TRUNCATE erasure_report, provisioning_member_ops, governance_membership_record, rights_shadow_log, member_invite, poll_action CASCADE`
  vi.spyOn(console, 'error').mockImplementation(() => {})
}, 120_000)

afterAll(async () => {
  await clearLegacyRoster()
  const sql = getDb()
  await sql`TRUNCATE erasure_report, provisioning_member_ops, governance_membership_record, rights_shadow_log, member_invite, poll_action CASCADE`
  await sql.unsafe(`DROP OWNED BY ${ROLE}; DROP ROLE ${ROLE}`)
})

interface World {
  sub: string
  other: string
  personId: string
  adminId: string
  verwaltung: string
  unit1: string
  unit2: string
}

/**
 * A person with an elected and a helper membership, an office and an extra grant, in the legacy roster AND in the kernel model
 * (as after a cutover), with every other place their account id is written. `onlyAdmin`: the person is the one council admin.
 */
async function world(opts: { onlyAdmin?: boolean } = {}): Promise<World> {
  const sql = getDb()
  const sub = randomUUID()
  const other = randomUUID()
  const unit1 = await legacy.unit({ name: 'Erasure-Gremium' })
  const unit2 = await legacy.unit({ name: 'Erasure-Gruppe', kind: 'group' })
  await legacy.member({ unit: unit1, sub })
  await legacy.member({ unit: unit2, sub, type: 'unelected', voting: false })
  await legacy.member({ unit: unit1, sub: other })
  const seat = await legacy.seat({ unit: unit1, name: 'Vorsitz' })
  await legacy.assignment({ seat, sub })
  await legacy.history({ seat, sub, start: 'current_date - 400', end: 'current_date - 200' })
  await sql`INSERT INTO provisioning_resources (org_unit_id, subsystem, external_id, status) VALUES
              (${unit1}, 'keycloak', 'kc-group-1', 'ok'), (${unit2}, 'keycloak', 'kc-group-2', 'ok')`

  const ids = await kernelWrite(async (tx) => {
    const w = systemWriter(tx)
    const bodyId = await w.ensureBody({ appRootId: unit1, kindKey: 'referat', name: `Body ${unit1}` })
    const k1 = await w.ensureOrgUnit({ appUnitId: unit1, bodyId, parentOrgUnitId: null, kindKey: 'committee', name: 'Erasure-Gremium' })
    const k2 = await w.ensureOrgUnit({ appUnitId: unit2, bodyId, parentOrgUnitId: null, kindKey: 'group', name: 'Erasure-Gruppe' })
    const personId = await w.ensurePerson(sub, { name: 'Erika Beispiel', email: `erika+${sub.slice(0, 8)}@example.org` })
    const adminId = await w.ensurePerson(other, { name: 'Max Beispiel', email: `max+${other.slice(0, 8)}@example.org` })
    const verwaltung = await w.ensureAdministrationBody()
    await w.grantCustomerRole(opts.onlyAdmin ? personId : adminId, 'council_admin', verwaltung)
    await w.grantCustomerRole(personId, 'auditor', verwaltung)
    await w.startMembership({ bodyId, unitId: k1, personId, kind: 'elected_member', voting: true, validFrom: '2026-01-01' })
    await w.startMembership({ bodyId, unitId: k2, personId, kind: 'non_voting_helper', voting: false, validFrom: '2026-01-01' })
    const office = await w.upsertSeat({ appSeatId: seat, bodyId, unitId: k1, title: 'Vorsitz', fillMode: 'appointment', graceDays: 14, roleKey: null })
    await w.startTenure({ bodyId, seatId: office.seatId, personId, startsOn: '2026-01-01' })
    return { personId, adminId, verwaltung }
  })

  for (const user of [sub, other]) {
    await sql`INSERT INTO rights_shadow_log (site, module, right_key, scope_kind, user_id, old_allow, new_allow)
              VALUES ('erasure-test', 'kernel', 'idt.members.view', 'customer', ${user}, true, false)`
  }
  await sql`INSERT INTO rollout_flag (key, value, set_by) VALUES ('rights.mode.board', 'shadow', ${sub})`
  await sql`INSERT INTO roster_cutover_run (state, started_by, finished_at) VALUES ('verified', ${sub}, now())`
  const basis = sql.json({ kind: 'decision', note: 'Beispielvermerk' })
  await sql`INSERT INTO member_invite (kc_user_id, language, basis, invited_by, expires_at, state) VALUES
              (${sub}, 'de', ${basis}, ${other}, now() + interval '1 day', 'applied'),
              (${other}, 'de', ${basis}, ${sub}, now() + interval '1 day', 'applied')`
  return { sub, other, unit1, unit2, ...ids }
}

/** The customer's roster moves to the kernel model: the legacy roster tables are frozen from here on. */
async function flip(by: string) {
  await getDb()`INSERT INTO rollout_flag (key, value, set_by) VALUES ('roster.source', 'kernel', ${by})`
  resetRolloutCacheForTest()
}

const erase = (subjectId: string) => kernelErasureHook.erase({ tenantId: customerId, subjectId, db: hookDb() })

async function personRow(personId: string) {
  const [r] = await getDb()<{ account_state: string; display_name: string | null; email: string | null; idp_subject: string | null }[]>`
    SELECT account_state, display_name, email, idp_subject FROM idt.person WHERE person_id = ${personId}`
  return r!
}

async function openRows(personId: string) {
  const [r] = await getDb()<{ memberships: number; tenures: number; grants: number }[]>`
    SELECT (SELECT count(*)::int FROM idt.membership WHERE person_id = ${personId} AND idt.is_live(valid_from, valid_until, ended_at)) AS memberships,
           (SELECT count(*)::int FROM idt.tenure WHERE person_id = ${personId} AND idt.is_live(starts_on, ended_on, ended_at)) AS tenures,
           (SELECT count(*)::int FROM idt.authz_grant WHERE subject_person_id = ${personId} AND state IN ('scheduled', 'active')) AS grants`
  return r!
}

async function legacyRowsOf(sub: string): Promise<number> {
  const [r] = await getDb()<{ n: number }[]>`
    SELECT ((SELECT count(*) FROM org_unit_members WHERE user_keycloak_id = ${sub})
          + (SELECT count(*) FROM role_assignments WHERE user_keycloak_id = ${sub} OR assigned_by_keycloak_id = ${sub})
          + (SELECT count(*) FROM role_assignment_history WHERE user_keycloak_id = ${sub}))::int AS n`
  return r!.n
}

/** The rows as a signed-in person's write through the kernel API leaves them: that person is their last author. */
async function lastWrittenBy(table: 'person' | 'membership' | 'tenure', personId: string, authorId: string) {
  const sql = getDb()
  const written = await sql`
    UPDATE ${sql(`idt.${table}`)} SET updated_by_kind = 'person', updated_by = ${authorId} WHERE person_id = ${personId}`
  expect(written.count).toBeGreaterThan(0)
}

const PERSONAL_GONE = { account_state: 'erased', display_name: null, email: null, idp_subject: null }

describe('erasure with the roster in the kernel model', () => {
  it('ends every membership, tenure and grant, blanks the person, keeps the elected record and scrubs the frozen legacy rows', async () => {
    const w = await world()
    await flip(w.sub)

    const res = await erase(w.sub)

    expect(res).toMatchObject({ status: 'erased', counts: { idt_person_erased: 1, governance_membership_record: 1, org_unit_members: 2 } })
    expect(await openRows(w.personId)).toEqual({ memberships: 0, tenures: 0, grants: 0 })
    expect(await personRow(w.personId)).toEqual(PERSONAL_GONE)
    // the elected membership stays as a record, once, with no subject column
    const records = await getDb()<{ org_unit_id: string; membership_type: string; voting: boolean }[]>`
      SELECT org_unit_id, membership_type, voting FROM governance_membership_record`
    expect(records).toEqual([{ org_unit_id: w.unit1, membership_type: 'elected', voting: true }])
    expect(await legacyRowsOf(w.sub)).toBe(0)
    // the external groups of every unit the person was placed in are queued for removal
    const ops = await getDb()<{ org_unit_id: string }[]>`SELECT org_unit_id FROM provisioning_member_ops WHERE user_keycloak_id = ${w.sub} AND op = 'remove'`
    expect(ops.map((o) => o.org_unit_id).sort()).toEqual([w.unit1, w.unit2].sort())
    // the other person is untouched
    expect((await personRow(w.adminId)).account_state).toBe('active')
    expect(await legacyRowsOf(w.other)).toBe(1)
  })

  it.each(['membership', 'tenure', 'person'] as const)('erases a person whose %s rows were last written by a signed-in person', async (table) => {
    const w = await world()
    await lastWrittenBy(table, w.personId, w.adminId)
    await flip(w.other)

    expect(await erase(w.sub)).toMatchObject({ status: 'erased', counts: { idt_person_erased: 1 } })

    expect(await personRow(w.personId)).toEqual(PERSONAL_GONE)
    expect(await openRows(w.personId)).toEqual({ memberships: 0, tenures: 0, grants: 0 })
  })

  it('takes the account id out of the shadow log, the rollout flags, the cutover runs and the invites', async () => {
    const w = await world()
    await flip(w.sub)

    await erase(w.sub)

    const sql = getDb()
    const log = await sql<{ user_id: string | null }[]>`SELECT user_id FROM rights_shadow_log ORDER BY id`
    expect(log.map((r) => r.user_id)).toEqual([null, w.other])
    expect(await sql`SELECT set_by FROM rollout_flag ORDER BY key`).toEqual([{ set_by: 'erased' }, { set_by: 'erased' }])
    expect(await sql`SELECT started_by FROM roster_cutover_run`).toEqual([{ started_by: 'erased' }])
    // the own invitation is gone with its basis; the one the person made keeps the kind of the basis and loses the free text
    expect(await sql`SELECT kc_user_id, invited_by, basis FROM member_invite`).toEqual([{ kc_user_id: w.other, invited_by: NIL, basis: { kind: 'decision' } }])
  })

  it('takes the creator and the typed text out of the chat polls that still wait to act, and out of no other', async () => {
    const w = await world()
    await flip(w.other)
    const sql = getDb()
    const plan = { kind: 'meeting', title: 'Haushaltsrunde', place: 'Raum 1', minutes: 60, starts: { '1': '2027-01-12T17:00:00Z' } }
    for (const [event, creator] of [['$own', w.sub], ['$other', w.other]] as const) {
      await sql`INSERT INTO poll_action (room_id, event_id, unit_id, created_by, kind, plan, run_at)
                VALUES ('!erasure:matrix.test', ${event}, ${w.unit1}, ${creator}, 'meeting', ${sql.json(plan)}, now() + interval '1 day')`
    }

    expect(await erase(w.sub)).toMatchObject({ status: 'erased', counts: { poll_action: 1 } })

    expect(await sql`SELECT event_id, created_by, plan FROM poll_action ORDER BY event_id`).toEqual([
      { event_id: '$other', created_by: w.other, plan },
      { event_id: '$own', created_by: null, plan: { ...plan, title: '', place: '' } },
    ])
  })

  it('the tenant holds data of a person whose only trace is a waiting chat poll', async () => {
    const stranger = randomUUID()
    expect(await tenantHoldsSubjectData(hookDb(), customerId, stranger)).toBe(false)
    await getDb()`INSERT INTO poll_action (room_id, event_id, unit_id, created_by, kind, run_at)
                  VALUES ('!erasure:matrix.test', '$only', ${randomUUID()}, ${stranger}, 'meeting', now() + interval '1 day')`

    expect(await tenantHoldsSubjectData(hookDb(), customerId, stranger)).toBe(true)
  })

  it('a second run changes nothing', async () => {
    const w = await world()
    await flip(w.sub)
    await erase(w.sub)

    const again = await erase(w.sub)

    expect(again).toMatchObject({ status: 'erased', counts: { idt_person_erased: 0, governance_membership_record: 0, org_unit_members: 0, role_assignments: 0 } })
    expect(await getDb()`SELECT 1 FROM governance_membership_record`).toHaveLength(1)
  })

  it('the tenant holds data of a person known only in the kernel model, and none after the erasure', async () => {
    await world()
    const sub = randomUUID()
    await kernelWrite(async (tx) => systemWriter(tx).ensurePerson(sub, { name: 'Nur Kernel', email: `nur+${sub.slice(0, 8)}@example.org` }))
    await flip(randomUUID())
    expect(await tenantHoldsSubjectData(hookDb(), customerId, sub)).toBe(true)

    await erase(sub)

    expect(await tenantHoldsSubjectData(hookDb(), customerId, sub)).toBe(false)
  })

  it('writes an audit entry with ids only when a signed-in person asked', async () => {
    const w = await world()
    await flip(w.other)
    const token = `h.${Buffer.from(JSON.stringify({ sub: w.other })).toString('base64url')}.s`

    await runWithRequestStore({ accessToken: token }, () => erase(w.sub))

    const rows = await getDb()<{ user_id: string; new_value: string }[]>`
      SELECT user_id, new_value FROM audit_log WHERE field = 'person.erase' AND new_value LIKE ${'%' + w.personId + '%'}`
    expect(rows).toEqual([{ user_id: w.other, new_value: `${w.verwaltung}:${w.personId}:erasure` }])
  })

  it('the only council admin is refused and nothing is left half done', async () => {
    const w = await world({ onlyAdmin: true })
    await flip(w.other)

    await expect(erase(w.sub)).rejects.toThrow(/last_council_admin/)

    expect((await personRow(w.personId)).account_state).toBe('active')
    expect(await openRows(w.personId)).toMatchObject({ memberships: 2, tenures: 1 })
    expect(await legacyRowsOf(w.sub)).toBeGreaterThan(0)
    expect(await getDb()`SELECT 1 FROM governance_membership_record`).toHaveLength(0)
    expect(await getDb()`SELECT 1 FROM provisioning_member_ops`).toHaveLength(0)
  })

  it('the whole request for the only council admin stops before the ledger, the report and any module step', async () => {
    const w = await world({ onlyAdmin: true })
    await flip(w.other)
    const ledger = vi.fn(async () => {})
    const hookFor = vi.fn()

    await expect(
      startErasure(
        { subjectId: w.sub, requestedBy: w.other },
        { ...defaultErasureDeps(), hookFor, resolveSubject: async (id) => ({ id, username: 'x', email: null }) },
        ledger,
      ),
    ).rejects.toMatchObject({ code: 'last_council_admin' })

    expect(ledger).not.toHaveBeenCalled()
    expect(hookFor).not.toHaveBeenCalled()
    expect(await getDb()`SELECT 1 FROM erasure_report`).toHaveLength(0)
  })
})

describe('erasure with the roster still in the app tables', () => {
  it('scrubs the legacy rows as before and blanks the copy in the kernel model too', async () => {
    const w = await world()

    const res = await erase(w.sub)

    expect(res).toMatchObject({ status: 'erased', counts: { idt_person_erased: 1, governance_membership_record: 1, org_unit_members: 2 } })
    expect(await legacyRowsOf(w.sub)).toBe(0)
    expect(await personRow(w.personId)).toEqual(PERSONAL_GONE)
    expect(await openRows(w.personId)).toEqual({ memberships: 0, tenures: 0, grants: 0 })
  })

  it('a person who is the only council admin of that copy is erased as before; the copy loses name and address and the report says what stays', async () => {
    const w = await world({ onlyAdmin: true })

    const res = await erase(w.sub)

    expect(res.status).toBe('erased')
    expect(await legacyRowsOf(w.sub)).toBe(0)
    const row = await personRow(w.personId)
    expect(row.account_state).toBe('active')
    expect(row.display_name).toBe('unknown_member')
    expect(row.email).not.toContain('erika')
    const residuals = res.status === 'erased' ? (res.residuals ?? []) : []
    expect(residuals).toContainEqual(expect.objectContaining({ table: 'idt.person', column: 'idp_subject', rows: 1 }))
  })

  it('blanks the copy of the only council admin when a signed-in person last wrote its rows', async () => {
    const w = await world({ onlyAdmin: true })
    for (const table of ['person', 'membership', 'tenure'] as const) await lastWrittenBy(table, w.personId, w.adminId)

    expect((await erase(w.sub)).status).toBe('erased')

    expect(await personRow(w.personId)).toMatchObject({ account_state: 'active', display_name: 'unknown_member' })
  })

  it('a later cutover run still verifies after such an erasure', async () => {
    const sub = randomUUID()
    const other = randomUUID()
    const unit = await legacy.unit({ name: 'Erasure-Lauf' })
    await legacy.member({ unit, sub })
    await legacy.member({ unit, sub: other })
    const seat = await legacy.seat({ unit, name: 'Vorsitz' })
    await legacy.history({ seat, sub, start: 'current_date - 400', end: 'current_date - 200' })
    const kc = fakeKc({ users: [{ id: sub }, { id: other }] })
    const first = await runBackfill({ kc, actorId: other })
    expect(first.state).toBe('verified')

    expect((await erase(sub)).status).toBe('erased')

    const second = await runBackfill({ kc, actorId: other })
    expect(second.quarantined).toEqual([])
    expect(second.state).toBe('verified')
  })

  it('leaves a kernel model the app role has no access to yet, erases the rest and says what stays', async () => {
    const w = await world()
    await getDb().unsafe(`REVOKE ALL ON ALL TABLES IN SCHEMA idt FROM ${ROLE}; REVOKE USAGE ON SCHEMA idt FROM ${ROLE}`)

    const res = await erase(w.sub)

    expect(res).toMatchObject({ status: 'erased', counts: { idt_person_erased: 0, org_unit_members: 2 } })
    expect(res.status === 'erased' ? res.residuals : []).toContainEqual(expect.objectContaining({ table: 'idt.person', column: 'idp_subject', rows: null }))
    expect(await legacyRowsOf(w.sub)).toBe(0)
    expect((await personRow(w.personId)).account_state).toBe('active')
  })

  it('a database without the kernel model is no error', async () => {
    const sql = getDb()
    const sub = randomUUID()
    const unit = await legacy.unit({ name: 'Ohne-Kernel' })
    await legacy.member({ unit, sub })
    await sql.unsafe('DROP SCHEMA idt CASCADE')

    const res = await erase(sub)

    expect(res).toMatchObject({ status: 'erased', counts: { idt_person_erased: 0, org_unit_members: 1 } })
  })
})
