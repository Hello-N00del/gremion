// The cutover check (user management, U7; Review Focus 1): both sides are counted metric by metric and a difference is named.
import { beforeEach, describe, expect, it } from 'vitest'
import { getDb } from '../db'
import { runBackfill } from './backfill'
import { verifyCutover } from './verify'
import { accounts, fakeKc, legacy, resetRosterWorld, sub } from './testing/backfill-world'
import { inKernel } from './testing/idt-fixture'

const ACTOR = '0192f3e0-1a2b-7c3d-8e4f-0123456789a1'
let customerId: string
beforeEach(async () => {
  customerId = (await resetRosterWorld()).customerId
}, 120_000)

async function seeded() {
  const [a, b, boss] = [sub(), sub(), sub()]
  const unit = await legacy.unit({ name: 'Council', kind: 'council' })
  await legacy.member({ unit, sub: a, type: 'elected', voting: true })
  await legacy.member({ unit, sub: b, type: 'unelected', voting: false })
  const seat = await legacy.seat({ unit, name: 'Chair' })
  await legacy.assignment({ seat, sub: a, start: 'current_date - 10', end: 'current_date + 100' })
  const kc = fakeKc({ users: accounts(a, b, boss), roles: { 'council-admin': [boss] } })
  const report = await runBackfill({ kc, actorId: ACTOR })
  return { a, b, boss, unit, seat, kc, report }
}

const admin = (q: string) => inKernel(getDb(), customerId, (tx) => tx.unsafe(`SET LOCAL session_replication_role = replica; ${q}`))

describe('verifyCutover', () => {
  it('a customer that was backfilled is equal on every metric (the admin metrics need the realm role holders, so they are left out without them)', async () => {
    const { report } = await seeded()
    expect(report.state).toBe('verified')
    const v = await verifyCutover()
    expect(v.diffs).toEqual([])
    expect(v.ok).toBe(true)
    expect(Object.keys(v.counts)).not.toContain('admin_grants.council_admin')
    expect(Object.keys(v.counts)).toEqual(expect.arrayContaining(['persons', 'bodies', 'org_units', 'seats', 'memberships', 'tenures', 'grants.member', 'grants.helper', 'grants.office', 'voting_without_committee', 'office_without_committee']))
    // with the holders given, the admin grants are compared too
    const withAdmins = await verifyCutover({ admins: new Map([['council_admin', [report.adminSubjects[0]!]]]) })
    expect(withAdmins.counts['admin_grants.council_admin']).toEqual({ legacy: 1, idt: 1 })
    expect(withAdmins.ok).toBe(true)
  })

  it('deleting one backfilled membership makes it not ok and names memberships (and the grant derived from it)', async () => {
    await seeded()
    await admin(`DELETE FROM idt.authz_grant WHERE origin_membership_id = (SELECT membership_id FROM idt.membership WHERE voting LIMIT 1);
                 DELETE FROM idt.membership WHERE membership_id = (SELECT membership_id FROM idt.membership WHERE voting LIMIT 1)`)
    const v = await verifyCutover()
    expect(v.ok).toBe(false)
    expect(v.diffs).toEqual(expect.arrayContaining([{ metric: 'memberships', legacy: 2, idt: 1 }, { metric: 'grants.member', legacy: 1, idt: 0 }]))
  })

  it('a missing office tenure and a missing grant of the holder are named too', async () => {
    await seeded()
    await admin(`DELETE FROM idt.authz_grant WHERE source = 'seat_tenure'; DELETE FROM idt.tenure`)
    const v = await verifyCutover()
    expect(v.diffs.map((d) => d.metric)).toEqual(expect.arrayContaining(['tenures', 'grants.office']))
  })

  it('a voting member and an office without a committee are never equal to the legacy side (0)', async () => {
    const s = await seeded()
    await inKernel(getDb(), customerId, async (tx) => {
      const [{ body_id, person_id }] = (await tx`SELECT b.body_id, p.person_id FROM idt.body b, idt.person p WHERE b.kind_key <> 'verwaltung' AND p.idp_subject = ${s.a} LIMIT 1`) as unknown as { body_id: string; person_id: string }[]
      await tx`INSERT INTO idt.membership (customer_id, body_id, org_unit_id, person_id, participation_kind, voting, valid_from, source, created_by_kind, updated_by_kind)
               VALUES (idt.current_customer_id(), ${body_id}, NULL, ${person_id}, 'elected_member', true, current_date, 'admin', 'system', 'system')`
      await tx`INSERT INTO idt.seat (customer_id, body_id, title, seat_kind, fill_mode, holder_cardinality, voting, created_by_kind, updated_by_kind)
               VALUES (idt.current_customer_id(), ${body_id}, 'Loose', 'office', 'appointment', 'single', false, 'system', 'system')`
    })
    const v = await verifyCutover()
    expect(v.ok).toBe(false)
    expect(v.diffs).toEqual(expect.arrayContaining([{ metric: 'voting_without_committee', legacy: 0, idt: 1 }, { metric: 'office_without_committee', legacy: 0, idt: 1 }]))
  })

  it('a history row a live row supersedes is parked: it stays counted as a tenure and is compared as a superseded record', async () => {
    const s = await seeded()
    // the same office from the same day as the live assignment, another person: the live row holds the days
    const record = await legacy.history({ seat: s.seat, sub: s.b, start: 'current_date - 10', end: 'current_date + 100', reason: 'removed', createdAt: 'now()' })
    const run = await runBackfill({ kc: s.kc, actorId: ACTOR })
    expect(run.state).toBe('verified')
    expect(run.superseded).toEqual([{ table: 'role_assignment_history', id: record, code: 'same_day_restart' }])

    const v = await verifyCutover({ superseded: 1 })
    expect(v.diffs).toEqual([])
    expect(v.counts['tenures']).toEqual({ legacy: 2, idt: 2 })
    expect(v.counts['tenures.superseded']).toEqual({ legacy: 1, idt: 1 })
    const notes = (await inKernel(getDb(), customerId, (tx) => tx`SELECT before->>'record' AS record FROM idt.roster_change WHERE basis_note = 'superseded_record_parked'`)) as unknown as { record: string }[]
    expect(notes).toEqual([{ record }])
    // without the number of the run the metric is not compared
    expect(Object.keys((await verifyCutover()).counts)).not.toContain('tenures.superseded')

    // a parked row that lost its code is named
    await admin(`UPDATE idt.tenure SET warning_codes = array_remove(warning_codes, 'backfill_superseded') WHERE 'backfill_superseded' = ANY (warning_codes)`)
    const broken = await verifyCutover({ superseded: 1 })
    expect(broken.ok).toBe(false)
    expect(broken.diffs).toEqual([{ metric: 'tenures.superseded', legacy: 1, idt: 0 }])
  })

  it('verify reads only: the row counts of idt do not move', async () => {
    await seeded()
    const count = async () => Number(((await inKernel(getDb(), customerId, (tx) => tx`SELECT (SELECT count(*) FROM idt.membership) + (SELECT count(*) FROM idt.tenure) + (SELECT count(*) FROM idt.authz_grant) + (SELECT count(*) FROM idt.person) AS n`)) as unknown as { n: string }[])[0]!.n)
    const before = await count()
    await verifyCutover()
    expect(await count()).toBe(before)
  })
})
