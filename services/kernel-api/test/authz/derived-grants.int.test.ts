// U1 (usermgmt, Review Focus 2): removal is immediate and complete. Memberships and tenures materialise their rights as
// grants through database triggers (migration authz/0008); the PDP reads them like any other grant. Every "denied" case
// first asserts the matching "allowed" case on the same subject and resource, so a denial can never be a plain no_grant.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { decide } from '../../src/authz/pdp.ts'
import { inCustomerTx } from '../../src/authz/tx.ts'
import { connect, uuidv7 } from './db.ts'
import { buildWorld, dayOffset, insertCustomRole, insertMembership, insertOrgUnit, insertPerson, insertSeat, insertTenure, makeRegistry, originGrants, type World } from './world.ts'

const reg = makeRegistry(['publishing', 'votes', 'board', 'calendar', 'finance'])
let w: World
let committee: string
let group: string
const OFFICE = 'ofc_derived00001'
let n = 0
/** A customer-defined role key of the shape packages/rights accepts: cr_ plus 12 lower-case hex digits, unique per call. */
const crKey = (): string => `cr_${(0xabc000000000 + (n += 1)).toString(16)}`

beforeAll(async () => {
  w = await buildWorld('derived')
  committee = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'committee', 'Haushalt')
  group = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'group', 'Garten')
  await insertCustomRole(w.db.admin, w.db.customerId, OFFICE, { owner: committee, capabilityKeys: ['cal.event.manage'] })
})
afterAll(async () => {
  await w?.db.close()
})

/** A fresh active person per case: the membership EXCLUDE is per person, and a grant list per person stays readable. */
async function person(): Promise<string> {
  const id = uuidv7()
  n += 1
  await insertPerson(w.db.admin, w.db.customerId, id, `derived-${n}`)
  return id
}
const mayRead = async (personId: string, unit: string): Promise<boolean> =>
  (await decide(w.db.app, reg.read, { customerId: w.db.customerId, subject: { personId }, bodyId: w.bodyA, capability: 'gov.nonpublic.read', resource: { kind: 'org_unit', id: unit } })).allow
const mayManage = async (personId: string): Promise<boolean> =>
  (await decide(w.db.app, reg.read, { customerId: w.db.customerId, subject: { personId }, bodyId: w.bodyA, capability: 'cal.event.manage', resource: { kind: 'org_unit', id: committee } })).allow
const sql = <T extends Record<string, unknown>>(text: string) => w.db.admin.unsafe<T[]>(text)

describe('membership -> membership_default grant', () => {
  it('a started membership has exactly one live member grant for its unit; ending it removes the rights in the same statement', async () => {
    const p = await person()
    const m = await insertMembership(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: committee, personId: p, validFrom: await dayOffset(w.db.admin, -10) })
    const g = await originGrants(w.db.admin, { membershipId: m })
    expect(g).toHaveLength(1)
    expect([g[0]!.role_key, g[0]!.state, g[0]!.source, g[0]!.resource_kind, g[0]!.resource_id, g[0]!.valid_until]).toEqual(['member', 'active', 'membership_default', 'org_unit', committee, null])
    expect(await mayRead(p, committee)).toBe(true)

    await w.db.admin`UPDATE idt.membership SET valid_until = current_date - 1, end_reason = 'resigned' WHERE membership_id = ${m}::uuid`
    const after = await originGrants(w.db.admin, { membershipId: m })
    expect(after).toHaveLength(1)
    expect([after[0]!.state, after[0]!.revoke_reason, after[0]!.revoked_by_kind]).toEqual(['revoked', 'origin_ended', 'system'])
    expect(await mayRead(p, committee)).toBe(false)
  })

  it('"end now" (valid_until today AND ended_at now) leaves no grant at once; a PLANNED end today stays live until midnight', async () => {
    const pNow = await person()
    const pPlanned = await person()
    const from = await dayOffset(w.db.admin, -10)
    const mNow = await insertMembership(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: committee, personId: pNow, validFrom: from })
    const mPlanned = await insertMembership(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: committee, personId: pPlanned, validFrom: from })
    expect(await mayRead(pNow, committee)).toBe(true)
    expect(await mayRead(pPlanned, committee)).toBe(true)

    await w.db.admin`UPDATE idt.membership SET valid_until = current_date, end_reason = 'removed', ended_at = now() WHERE membership_id = ${mNow}::uuid`
    await w.db.admin`UPDATE idt.membership SET valid_until = current_date, end_reason = 'resigned' WHERE membership_id = ${mPlanned}::uuid`

    const now = await originGrants(w.db.admin, { membershipId: mNow })
    expect(now.map((g) => g.state)).toEqual(['revoked'])
    expect((await sql<{ live: boolean; stored: boolean }>(`SELECT idt.is_live(valid_from, valid_until, ended_at) AS live, valid_until = current_date AS stored FROM idt.membership WHERE membership_id = '${mNow}'`))[0]).toEqual({ live: false, stored: true })
    expect(await mayRead(pNow, committee)).toBe(false)

    const planned = await originGrants(w.db.admin, { membershipId: mPlanned })
    const live = planned.filter((g) => g.state === 'active')
    expect(live).toHaveLength(1)
    expect((await sql<{ ok: boolean }>(`SELECT valid_until = (current_date + 1)::timestamptz AS ok FROM idt.authz_grant WHERE grant_id = '${live[0]!.grant_id}'`))[0]!.ok).toBe(true)
    expect((await sql<{ live: boolean }>(`SELECT idt.is_live(valid_from, valid_until, ended_at) AS live FROM idt.membership WHERE membership_id = '${mPlanned}'`))[0]!.live).toBe(true)
    expect(await mayRead(pPlanned, committee)).toBe(true)
  })

  it('an end date of tomorrow gives valid_until = the day after tomorrow, 00:00', async () => {
    const p = await person()
    const m = await insertMembership(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: committee, personId: p, validFrom: await dayOffset(w.db.admin, -3), validUntil: await dayOffset(w.db.admin, 1) })
    const g = await originGrants(w.db.admin, { membershipId: m })
    expect(g).toHaveLength(1)
    expect((await sql<{ ok: boolean }>(`SELECT valid_until = (current_date + 2)::timestamptz AS ok FROM idt.authz_grant WHERE grant_id = '${g[0]!.grant_id}'`))[0]!.ok).toBe(true)
  })

  it('a history row inserted with a past end gets no grant at all', async () => {
    const p = await person()
    const m = await insertMembership(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: committee, personId: p, validFrom: await dayOffset(w.db.admin, -30), validUntil: await dayOffset(w.db.admin, -10) })
    expect(await originGrants(w.db.admin, { membershipId: m })).toHaveLength(0)
  })

  it('a membership that starts in the future is scheduled and grants nothing yet', async () => {
    const p = await person()
    const m = await insertMembership(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: committee, personId: p, validFrom: await dayOffset(w.db.admin, 3) })
    const g = await originGrants(w.db.admin, { membershipId: m })
    expect(g.map((x) => x.state)).toEqual(['scheduled'])
    expect(await mayRead(p, committee)).toBe(false)
  })

  it.each([
    ['elected_member', 'committee', 'member'],
    ['employee', 'committee', 'member'],
    ['non_voting_helper', 'committee', 'helper'],
    ['initiative_lead', 'committee', 'initiative_lead'],
    ['initiative_member', 'committee', 'member'],
    ['initiative_member', 'group', 'member'],
  ] as const)('%s in a %s unit holds the role %s', async (kind, unitKind, role) => {
    const p = await person()
    const m = await insertMembership(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: unitKind === 'group' ? group : committee, personId: p, kind, voting: kind === 'elected_member' || kind === 'employee', validFrom: await dayOffset(w.db.admin, -1) })
    const g = await originGrants(w.db.admin, { membershipId: m })
    expect(g.map((x) => x.role_key)).toEqual([role])
  })

  it('a membership INSERT without the customer context is refused and stores nothing (the grant could not be written under RLS)', async () => {
    const p = await person()
    const bare = connect('t081_derived')
    try {
      const e = await bare`
        INSERT INTO idt.membership (membership_id, customer_id, body_id, org_unit_id, person_id, participation_kind, voting, valid_from, source, created_by_kind, updated_by_kind)
        VALUES (${uuidv7()}::uuid, ${w.db.customerId}::uuid, ${w.bodyA}::uuid, ${committee}::uuid, ${p}::uuid, 'elected_member', true, current_date, 'admin', 'system', 'system')`.then(
        () => 'ok',
        (x: { code?: string; message?: string }) => `${x.code} ${x.message}`,
      )
      expect(e).toMatch(/^23514 no customer context/)
      expect((await w.db.admin`SELECT count(*)::int AS n FROM idt.membership WHERE person_id = ${p}::uuid`)[0]!.n).toBe(0)
    } finally {
      await bare.end({ timeout: 5 })
    }
  })

  it('a body-level membership (no unit) is a grant without a resource', async () => {
    const p = await person()
    const m = await insertMembership(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: null, personId: p, validFrom: await dayOffset(w.db.admin, -1) })
    const g = await originGrants(w.db.admin, { membershipId: m })
    expect([g[0]!.resource_kind, g[0]!.resource_id]).toEqual([null, null])
  })

  it('an UPDATE that touches only warning_codes leaves the grant row unchanged', async () => {
    const p = await person()
    const m = await insertMembership(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: committee, personId: p, validFrom: await dayOffset(w.db.admin, -1) })
    const before = await originGrants(w.db.admin, { membershipId: m })
    await w.db.admin`UPDATE idt.membership SET warning_codes = ARRAY['check_me'] WHERE membership_id = ${m}::uuid`
    await w.db.admin`UPDATE idt.membership SET voting = false WHERE membership_id = ${m}::uuid`
    const after = await originGrants(w.db.admin, { membershipId: m })
    expect(after).toEqual(before)
    expect(after).toHaveLength(1)
  })

  it('moving a membership to another person closes the first person\'s grant and opens the second\'s', async () => {
    const a = await person()
    const b = await person()
    const m = await insertMembership(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: committee, personId: a, validFrom: await dayOffset(w.db.admin, -1) })
    expect(await mayRead(a, committee)).toBe(true)
    await w.db.admin`UPDATE idt.membership SET person_id = ${b}::uuid WHERE membership_id = ${m}::uuid`
    expect(await mayRead(a, committee)).toBe(false)
    expect(await mayRead(b, committee)).toBe(true)
  })

  it('the triggers work under the app role with the customer context (SECURITY DEFINER, FORCE RLS)', async () => {
    const p = await person()
    const id = uuidv7()
    await inCustomerTx(w.db.app, w.db.customerId, async (tx) => {
      await tx`
        INSERT INTO idt.membership (membership_id, customer_id, body_id, org_unit_id, person_id, participation_kind, voting, valid_from, source, created_by_kind, updated_by_kind)
        VALUES (${id}::uuid, ${w.db.customerId}::uuid, ${w.bodyA}::uuid, ${committee}::uuid, ${p}::uuid, 'elected_member', true, current_date, 'admin', 'system', 'system')`
    })
    expect(await mayRead(p, committee)).toBe(true)
  })

  it('a missing role row fails loudly and writes nothing (the vendor catalogue must be synced first)', async () => {
    const bare = await buildWorld('derivedbare', undefined, ['h1'])
    try {
      const u = await insertOrgUnit(bare.db.admin, bare.db.customerId, bare.bodyA, 'committee', 'Kasse')
      await bare.db.admin`DELETE FROM idt.role WHERE role_key = 'helper'`
      const e = await insertMembership(bare.db.admin, bare.db.customerId, { bodyId: bare.bodyA, orgUnitId: u, personId: bare.persons.h1!, kind: 'non_voting_helper', voting: false, validFrom: '2026-01-01' }).then(
        () => 'ok',
        (x: { code?: string }) => x.code,
      )
      expect(e).toBe('23503')
      expect((await bare.db.admin`SELECT count(*)::int AS n FROM idt.membership`)[0]!.n).toBe(0)
    } finally {
      await bare.db.close()
    }
  })
})

// Amendment A14: what an ordinary member of a `group` unit may do is a setting of that group (org_unit.member_role_key).
// NULL means the member bundle, so nobody loses anything without a deliberate change. The setting reaches the grant
// through the existing membership trigger: the one writer touches the unit's rows (SET participation_kind = participation_kind).
describe('group unit member_role_key (A14)', () => {
  async function groupUnit(memberRoleKey: string | null, kind: 'group' | 'committee' = 'group'): Promise<string> {
    const u = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, kind, `U${(n += 1)}`)
    if (memberRoleKey !== null) await w.db.admin`UPDATE idt.org_unit SET member_role_key = ${memberRoleKey} WHERE org_unit_id = ${u}::uuid`
    return u
  }
  async function join(unit: string, kind: 'initiative_member' | 'elected_member' = 'initiative_member'): Promise<string> {
    const p = await person()
    return insertMembership(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: unit, personId: p, kind, voting: kind === 'elected_member', validFrom: await dayOffset(w.db.admin, -1) })
  }
  const roleOf = async (m: string) => (await originGrants(w.db.admin, { membershipId: m })).filter((x) => x.state === 'active').map((x) => x.role_key)
  const refusal = (f: () => Promise<unknown>) => f().then(() => 'ok', (x: { code?: string; message?: string }) => `${x.code} ${x.message}`)

  it('NULL (the default) is the member bundle', async () => {
    expect(await roleOf(await join(await groupUnit(null)))).toEqual(['member'])
  })

  it.each(['member', 'helper', 'initiative_member'])('the built-in %s is conferred as set', async (key) => {
    expect(await roleOf(await join(await groupUnit(key)))).toEqual([key])
  })

  it('a customer-defined body role owned by this group is conferred', async () => {
    const u = await groupUnit(null)
    const key = crKey()
    await insertCustomRole(w.db.admin, w.db.customerId, key, { owner: u, capabilityKeys: ['cal.event.manage'] })
    await w.db.admin`UPDATE idt.org_unit SET member_role_key = ${key} WHERE org_unit_id = ${u}::uuid`
    expect(await roleOf(await join(u))).toEqual([key])
  })

  it.each([
    ['an admin role', 'council_admin'],
    ['an unknown key', 'no_such_role'],
    ['a vendor role that is not one of the three', 'initiative_lead'],
  ])('%s is refused with unit_member_role_invalid, and nothing is stored', async (_label, key) => {
    const u = await groupUnit(key)
    const p = await person()
    const e = await refusal(() => insertMembership(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: u, personId: p, kind: 'initiative_member', voting: false, validFrom: '2026-01-01' }))
    expect(e).toMatch(/^23514 unit_member_role_invalid/)
    expect((await w.db.admin`SELECT count(*)::int AS n FROM idt.membership WHERE person_id = ${p}::uuid`)[0]!.n).toBe(0)
  })

  it.each([
    ['a role flagged privileged', { privileged: true }],
    ['a role carrying a privileged capability', { capabilityKeys: ['cal.event.manage', 'idt.membership.manage'] }],
  ])('%s owned by this group is refused with unit_member_role_invalid, and nothing is stored', async (_label, extra) => {
    const u = await groupUnit(null)
    const key = crKey()
    await insertCustomRole(w.db.admin, w.db.customerId, key, { owner: u, ...extra })
    await w.db.admin`UPDATE idt.org_unit SET member_role_key = ${key} WHERE org_unit_id = ${u}::uuid`
    const p = await person()
    const e = await refusal(() => insertMembership(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: u, personId: p, kind: 'initiative_member', voting: false, validFrom: '2026-01-01' }))
    expect(e).toMatch(/^23514 unit_member_role_invalid/)
    expect((await w.db.admin`SELECT count(*)::int AS n FROM idt.membership WHERE person_id = ${p}::uuid`)[0]!.n).toBe(0)
  })

  it('a custom role owned by ANOTHER unit, a retired one and a customer-scope one are refused', async () => {
    const u = await groupUnit(null)
    const other = crKey()
    const retired = crKey()
    const wide = crKey()
    await insertCustomRole(w.db.admin, w.db.customerId, other, { owner: committee })
    await insertCustomRole(w.db.admin, w.db.customerId, retired, { owner: u, state: 'retired' })
    await insertCustomRole(w.db.admin, w.db.customerId, wide, { owner: u, scopeLevel: 'customer' })
    for (const key of [other, retired, wide]) {
      await w.db.admin`UPDATE idt.org_unit SET member_role_key = ${key} WHERE org_unit_id = ${u}::uuid`
      const p = await person()
      const e = await refusal(() => insertMembership(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: u, personId: p, kind: 'initiative_member', voting: false, validFrom: '2026-01-01' }))
      expect(e, key).toMatch(/^23514 unit_member_role_invalid/)
    }
  })

  it('the setting applies to initiative_member in a group only: other kinds and other unit kinds ignore it (even an invalid value)', async () => {
    const g = await groupUnit('council_admin')
    expect(await roleOf(await join(g, 'elected_member'))).toEqual(['member'])
    const c = await groupUnit('council_admin', 'committee')
    expect(await roleOf(await join(c))).toEqual(['member'])
  })

  it('a change reaches the grants through one touch of the unit\'s rows: the old grant is revoked origin_ended, a new one opens', async () => {
    const u = await groupUnit(null)
    const m = await join(u)
    expect(await roleOf(m)).toEqual(['member'])
    await w.db.admin`UPDATE idt.org_unit SET member_role_key = 'helper' WHERE org_unit_id = ${u}::uuid`
    expect(await roleOf(m)).toEqual(['member']) // nothing happens until the writer touches the rows
    await w.db.admin`UPDATE idt.membership SET participation_kind = participation_kind WHERE org_unit_id = ${u}::uuid`
    const all = await originGrants(w.db.admin, { membershipId: m })
    expect(all.map((x) => [x.role_key, x.state, x.revoke_reason])).toEqual([['member', 'revoked', 'origin_ended'], ['helper', 'active', null]])
  })

  it('ended rows get no grant back when the unit rows are touched', async () => {
    const u = await groupUnit('helper')
    const live = await join(u)
    const ended = await join(u)
    await w.db.admin`UPDATE idt.membership SET valid_until = current_date, end_reason = 'resigned', ended_at = now() WHERE membership_id = ${ended}::uuid`
    expect(await roleOf(ended)).toEqual([])
    await w.db.admin`UPDATE idt.org_unit SET member_role_key = NULL WHERE org_unit_id = ${u}::uuid`
    await w.db.admin`UPDATE idt.membership SET participation_kind = participation_kind WHERE org_unit_id = ${u}::uuid`
    expect(await roleOf(live)).toEqual(['member'])
    expect(await roleOf(ended)).toEqual([])
  })
})

describe('tenure -> seat_tenure grant', () => {
  it('an office holder holds the office bundle for the seat\'s unit; a planned end plus the seat\'s grace days sets valid_until', async () => {
    const p = await person()
    const d = await dayOffset(w.db.admin, 10)
    const t = await insertTenure(w.db.admin, w.db.customerId, { bodyId: w.bodyA, seatId: await freshSeat(), personId: p, startsOn: await dayOffset(w.db.admin, -5), plannedEndOn: d })
    const g = await originGrants(w.db.admin, { tenureId: t })
    expect(g).toHaveLength(1)
    expect([g[0]!.role_key, g[0]!.source, g[0]!.resource_kind, g[0]!.resource_id]).toEqual([OFFICE, 'seat_tenure', 'org_unit', committee])
    // grace_days = 14 -> planned end + 14 days, valid until the end of that day
    expect((await sql<{ ok: boolean }>(`SELECT valid_until = (DATE '${d}' + 15)::timestamptz AS ok FROM idt.authz_grant WHERE grant_id = '${g[0]!.grant_id}'`))[0]!.ok).toBe(true)
    expect(await mayManage(p)).toBe(true)
  })

  it('the seat\'s own grace_days count', async () => {
    const p = await person()
    const d = await dayOffset(w.db.admin, 10)
    const s = await freshSeat(3)
    const t = await insertTenure(w.db.admin, w.db.customerId, { bodyId: w.bodyA, seatId: s, personId: p, startsOn: await dayOffset(w.db.admin, -5), plannedEndOn: d })
    const g = await originGrants(w.db.admin, { tenureId: t })
    expect((await sql<{ ok: boolean }>(`SELECT valid_until = (DATE '${d}' + 4)::timestamptz AS ok FROM idt.authz_grant WHERE grant_id = '${g[0]!.grant_id}'`))[0]!.ok).toBe(true)
  })

  it('"end now" (ended_on today AND ended_at now): date stored as given, the grant closed, no replacement, denied at once', async () => {
    const p = await person()
    const t = await insertTenure(w.db.admin, w.db.customerId, { bodyId: w.bodyA, seatId: await freshSeat(), personId: p, startsOn: await dayOffset(w.db.admin, -5) })
    expect(await mayManage(p)).toBe(true)
    await w.db.admin`UPDATE idt.tenure SET ended_on = current_date, end_reason = 'removed', ended_at = now() WHERE tenure_id = ${t}::uuid`
    const g = await originGrants(w.db.admin, { tenureId: t })
    expect(g.map((x) => [x.state, x.revoke_reason])).toEqual([['revoked', 'origin_ended']])
    const row = (await sql<{ same_day: boolean; live: boolean }>(`SELECT ended_on = current_date AS same_day, idt.is_live(starts_on, ended_on, ended_at) AS live FROM idt.tenure WHERE tenure_id = '${t}'`))[0]!
    expect(row).toEqual({ same_day: true, live: false })
    expect(await mayManage(p)).toBe(false)
  })

  it('a PLANNED end today (ended_at NULL) keeps a grant that runs until tomorrow 00:00', async () => {
    const p = await person()
    const t = await insertTenure(w.db.admin, w.db.customerId, { bodyId: w.bodyA, seatId: await freshSeat(), personId: p, startsOn: await dayOffset(w.db.admin, -5) })
    await w.db.admin`UPDATE idt.tenure SET ended_on = current_date, end_reason = 'term_end' WHERE tenure_id = ${t}::uuid`
    const live = (await originGrants(w.db.admin, { tenureId: t })).filter((x) => x.state === 'active')
    expect(live).toHaveLength(1)
    expect((await sql<{ ok: boolean }>(`SELECT valid_until = (current_date + 1)::timestamptz AS ok FROM idt.authz_grant WHERE grant_id = '${live[0]!.grant_id}'`))[0]!.ok).toBe(true)
    expect((await sql<{ live: boolean }>(`SELECT idt.is_live(starts_on, ended_on, ended_at) AS live FROM idt.tenure WHERE tenure_id = '${t}'`))[0]!.live).toBe(true)
    expect(await mayManage(p)).toBe(true)
  })

  it('an end date of tomorrow gives valid_until = the day after tomorrow, 00:00', async () => {
    const p = await person()
    const t = await insertTenure(w.db.admin, w.db.customerId, { bodyId: w.bodyA, seatId: await freshSeat(), personId: p, startsOn: await dayOffset(w.db.admin, -5), endedOn: await dayOffset(w.db.admin, 1) })
    const g = await originGrants(w.db.admin, { tenureId: t })
    expect(g).toHaveLength(1)
    expect((await sql<{ ok: boolean }>(`SELECT valid_until = (current_date + 2)::timestamptz AS ok FROM idt.authz_grant WHERE grant_id = '${g[0]!.grant_id}'`))[0]!.ok).toBe(true)
  })

  it('a history row inserted with a past end gets no grant', async () => {
    const p = await person()
    const t = await insertTenure(w.db.admin, w.db.customerId, { bodyId: w.bodyA, seatId: await freshSeat(), personId: p, startsOn: await dayOffset(w.db.admin, -30), endedOn: await dayOffset(w.db.admin, -10) })
    expect(await originGrants(w.db.admin, { tenureId: t })).toHaveLength(0)
  })

  it('a tenure INSERT without the customer context is refused and stores nothing (a hidden seat must not read as "confers no role")', async () => {
    const p = await person()
    const seat = await freshSeat()
    const bare = connect('t081_derived')
    try {
      const e = await bare`
        INSERT INTO idt.tenure (tenure_id, customer_id, body_id, seat_id, seat_holder_cardinality, person_id, starts_on, source, created_by_kind, updated_by_kind)
        VALUES (${uuidv7()}::uuid, ${w.db.customerId}::uuid, ${w.bodyA}::uuid, ${seat}::uuid, 'single', ${p}::uuid, current_date, 'appointment', 'system', 'system')`.then(
        () => 'ok',
        (x: { code?: string; message?: string }) => `${x.code} ${x.message}`,
      )
      expect(e).toMatch(/^23514 no customer context/)
      expect((await w.db.admin`SELECT count(*)::int AS n FROM idt.tenure WHERE person_id = ${p}::uuid`)[0]!.n).toBe(0)
    } finally {
      await bare.end({ timeout: 5 })
    }
  })

  it('a seat without a conferred role grants nothing', async () => {
    const p = await person()
    const s = await insertSeat(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: committee, conferredRoleKey: null })
    const t = await insertTenure(w.db.admin, w.db.customerId, { bodyId: w.bodyA, seatId: s, personId: p, startsOn: await dayOffset(w.db.admin, -1) })
    expect(await originGrants(w.db.admin, { tenureId: t })).toHaveLength(0)
  })

  // A seat row that predates the guard of migration 0007 (or was written with the trigger off) can name a role the guard would
  // refuse. The tenure must then fail loudly with the guard's own token, never hand out that role.
  it.each([
    ['owned by another unit', async (other: string) => insertCustomRole(w.db.admin, w.db.customerId, 'ofc_pre_other001', { owner: other }), 'ofc_pre_other001'],
    ['retired', async () => insertCustomRole(w.db.admin, w.db.customerId, 'ofc_pre_retired1', { owner: committee, state: 'retired' }), 'ofc_pre_retired1'],
    ['customer-scoped', async () => insertCustomRole(w.db.admin, w.db.customerId, 'ofc_pre_custome1', { owner: committee, scopeLevel: 'customer' }), 'ofc_pre_custome1'],
    ['unowned', async () => insertCustomRole(w.db.admin, w.db.customerId, 'ofc_pre_unowned1'), 'ofc_pre_unowned1'],
    ['unknown', async () => undefined, 'ofc_pre_unknown01'],
  ])('a seat whose conferred role the seat guard would refuse (%s) makes the tenure fail with seat_bundle_invalid and stores nothing', async (_label, setup, roleKey) => {
    await setup(await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'committee', `Other${(n += 1)}`))
    const p = await person()
    let seat: string
    await w.db.admin`ALTER TABLE idt.seat DISABLE TRIGGER seat_bundle_trg`
    try {
      seat = await insertSeat(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: committee, conferredRoleKey: roleKey })
    } finally {
      await w.db.admin`ALTER TABLE idt.seat ENABLE TRIGGER seat_bundle_trg`
    }
    const e = await w.db.admin`
      INSERT INTO idt.tenure (tenure_id, customer_id, body_id, seat_id, seat_holder_cardinality, person_id, starts_on, source, created_by_kind, updated_by_kind)
      VALUES (${uuidv7()}::uuid, ${w.db.customerId}::uuid, ${w.bodyA}::uuid, ${seat!}::uuid, 'single', ${p}::uuid, current_date, 'appointment', 'system', 'system')`.then(
      () => 'ok',
      (x: { code?: string; message?: string }) => `${x.code} ${x.message}`,
    )
    expect(e).toMatch(/^23514 seat_bundle_invalid/)
    expect((await w.db.admin`SELECT count(*)::int AS n FROM idt.tenure WHERE person_id = ${p}::uuid`)[0]!.n).toBe(0)
  })

  it('a tenure that is already over (a history row) is not held to the bundle: it grants nothing and stores', async () => {
    const p = await person()
    await insertCustomRole(w.db.admin, w.db.customerId, 'ofc_pre_history1', { owner: committee, state: 'retired' })
    await w.db.admin`ALTER TABLE idt.seat DISABLE TRIGGER seat_bundle_trg`
    let seat: string
    try {
      seat = await insertSeat(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: committee, conferredRoleKey: 'ofc_pre_history1' })
    } finally {
      await w.db.admin`ALTER TABLE idt.seat ENABLE TRIGGER seat_bundle_trg`
    }
    const t = await insertTenure(w.db.admin, w.db.customerId, { bodyId: w.bodyA, seatId: seat!, personId: p, startsOn: await dayOffset(w.db.admin, -30), endedOn: await dayOffset(w.db.admin, -10) })
    expect(await originGrants(w.db.admin, { tenureId: t })).toHaveLength(0)
  })

  it('an UPDATE that touches only warning_codes leaves the grant row unchanged', async () => {
    const p = await person()
    const t = await insertTenure(w.db.admin, w.db.customerId, { bodyId: w.bodyA, seatId: await freshSeat(), personId: p, startsOn: await dayOffset(w.db.admin, -1) })
    const before = await originGrants(w.db.admin, { tenureId: t })
    await w.db.admin`UPDATE idt.tenure SET warning_codes = ARRAY['check_me'] WHERE tenure_id = ${t}::uuid`
    expect(await originGrants(w.db.admin, { tenureId: t })).toEqual(before)
    expect(before).toHaveLength(1)
  })

  it('same-day succession (predecessor ends the day before the successor starts) leaves exactly one live grant', async () => {
    const a = await person()
    const b = await person()
    const s = await freshSeat()
    const first = await insertTenure(w.db.admin, w.db.customerId, { bodyId: w.bodyA, seatId: s, personId: a, startsOn: await dayOffset(w.db.admin, -10) })
    expect(await mayManage(a)).toBe(true)
    await w.db.admin`UPDATE idt.tenure SET ended_on = current_date - 1, end_reason = 'succeeded' WHERE tenure_id = ${first}::uuid`
    const second = await insertTenure(w.db.admin, w.db.customerId, { bodyId: w.bodyA, seatId: s, personId: b, startsOn: await dayOffset(w.db.admin, 0) })
    const live = await sql<{ n: number }>(`SELECT count(*)::int AS n FROM idt.authz_grant WHERE origin_tenure_id IN ('${first}', '${second}') AND state IN ('active', 'scheduled')`)
    expect(live[0]!.n).toBe(1)
    expect(await mayManage(a)).toBe(false)
    expect(await mayManage(b)).toBe(true)
  })
})

// Review follow-up: ending or shortening a row must never be refused because its role no longer qualifies (a role retired,
// unowned or moved after the row was written). The old grant stays closed, no new one is written, nothing raises. INSERT and
// any UPDATE that starts, moves or extends keep the loud refusal.
describe('ending or shortening a row whose role no longer qualifies', () => {
  const refusal = (f: () => Promise<unknown>) => f().then(() => 'ok', (x: { code?: string; message?: string }) => `${x.code} ${x.message}`)
  const open = (rows: { state: string }[]) => rows.filter((x) => x.state === 'active' || x.state === 'scheduled')

  // A tenure on a seat whose office bundle was valid when the row was written; `breakRole` then makes it fail the seat guard's rule.
  type Break = 'retired' | 'unowned'
  async function brokenTenure(how: Break, window: { plannedEndOn?: string; endedOn?: string } = {}, expectGrant = true) {
    n += 1
    const key = `ofc_brk${String(n).padStart(8, '0')}`
    await insertCustomRole(w.db.admin, w.db.customerId, key, { owner: committee, capabilityKeys: ['cal.event.manage'] })
    const seat = await insertSeat(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: committee, conferredRoleKey: key })
    const otherSeat = await insertSeat(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: committee, conferredRoleKey: key })
    const personId = await person()
    const otherPerson = await person()
    const tenure = await insertTenure(w.db.admin, w.db.customerId, { bodyId: w.bodyA, seatId: seat, personId, startsOn: await dayOffset(w.db.admin, -5), ...window })
    expect(open(await originGrants(w.db.admin, { tenureId: tenure }))).toHaveLength(expectGrant ? 1 : 0)
    if (how === 'retired') await w.db.admin`UPDATE idt.role SET state = 'retired' WHERE role_key = ${key}`
    else await w.db.admin`UPDATE idt.role SET owner_org_unit_id = NULL WHERE role_key = ${key}`
    return { key, seat, otherSeat, personId, otherPerson, tenure }
  }

  const tenureEnds: [string, (t: string) => Promise<unknown>, boolean][] = [
    ['a planned end today', (t) => w.db.admin`UPDATE idt.tenure SET ended_on = current_date, end_reason = 'term_end' WHERE tenure_id = ${t}::uuid`, false],
    ['a planned end in a week', (t) => w.db.admin`UPDATE idt.tenure SET ended_on = current_date + 7, end_reason = 'term_end' WHERE tenure_id = ${t}::uuid`, false],
    ['"end now"', (t) => w.db.admin`UPDATE idt.tenure SET ended_on = current_date, end_reason = 'resigned', ended_at = now() WHERE tenure_id = ${t}::uuid`, false],
    ['a planned end date set on an open row', (t) => w.db.admin`UPDATE idt.tenure SET planned_end_on = current_date + 2 WHERE tenure_id = ${t}::uuid`, false],
    ['a shorter planned end', (t) => w.db.admin`UPDATE idt.tenure SET planned_end_on = current_date + 3 WHERE tenure_id = ${t}::uuid`, true],
  ]
  for (const how of ['retired', 'unowned'] as const) {
    it.each(tenureEnds)(`tenure whose bundle is ${how}: %s succeeds and leaves no live grant`, async (_label, end, hasEnd) => {
      const t = await brokenTenure(how, hasEnd ? { plannedEndOn: await dayOffset(w.db.admin, 30) } : {})
      expect(await refusal(() => end(t.tenure))).toBe('ok')
      const grants = await originGrants(w.db.admin, { tenureId: t.tenure })
      expect(open(grants)).toHaveLength(0)
      expect(grants.map((g) => [g.state, g.revoke_reason])).toEqual([['revoked', 'origin_ended']])
    })
  }

  it.each([
    ['extending the end', (t: string) => w.db.admin`UPDATE idt.tenure SET ended_on = current_date + 10 WHERE tenure_id = ${t}::uuid`],
    ['removing the end', (t: string) => w.db.admin`UPDATE idt.tenure SET ended_on = NULL, end_reason = NULL WHERE tenure_id = ${t}::uuid`],
    ['a later planned end plus grace', (t: string) => w.db.admin`UPDATE idt.tenure SET ended_on = NULL, end_reason = NULL, planned_end_on = current_date + 20 WHERE tenure_id = ${t}::uuid`],
  ])('tenure whose bundle is retired: %s is still refused with seat_bundle_invalid, and the live grant is kept', async (_label, change) => {
    const t = await brokenTenure('retired', { endedOn: await dayOffset(w.db.admin, 3) })
    expect(await refusal(() => change(t.tenure))).toMatch(/^23514 seat_bundle_invalid/)
    expect(open(await originGrants(w.db.admin, { tenureId: t.tenure }))).toHaveLength(1)
  })

  it('tenure whose bundle is retired: moving it (another person, another seat, another start) is refused even together with a shorter end', async () => {
    const t = await brokenTenure('retired', { endedOn: await dayOffset(w.db.admin, 10) })
    const shorter = 'ended_on = current_date + 2'
    for (const set of [`person_id = '${t.otherPerson}'`, `seat_id = '${t.otherSeat}'`, 'starts_on = starts_on - 1', 'starts_on = starts_on + 1']) {
      expect(await refusal(() => sql(`UPDATE idt.tenure SET ${shorter}, ${set} WHERE tenure_id = '${t.tenure}'`)), set).toMatch(/^23514 seat_bundle_invalid/)
    }
    expect(open(await originGrants(w.db.admin, { tenureId: t.tenure }))).toHaveLength(1)
  })

  it('tenure: an INSERT for a seat whose bundle no longer qualifies is refused, with or without an end', async () => {
    const key = `ofc_brk${String((n += 1)).padStart(8, '0')}`
    await insertCustomRole(w.db.admin, w.db.customerId, key, { owner: committee, state: 'retired' })
    await w.db.admin`ALTER TABLE idt.seat DISABLE TRIGGER seat_bundle_trg`
    let seat: string
    try {
      seat = await insertSeat(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: committee, conferredRoleKey: key })
    } finally {
      await w.db.admin`ALTER TABLE idt.seat ENABLE TRIGGER seat_bundle_trg`
    }
    for (const window of [{ endedOn: await dayOffset(w.db.admin, 3) }, { plannedEndOn: await dayOffset(w.db.admin, 3) }]) {
      const p = await person()
      expect(await refusal(async () => insertTenure(w.db.admin, w.db.customerId, { bodyId: w.bodyA, seatId: seat!, personId: p, startsOn: await dayOffset(w.db.admin, 0), ...window }))).toMatch(/^23514 seat_bundle_invalid/)
      expect((await w.db.admin`SELECT count(*)::int AS n FROM idt.tenure WHERE person_id = ${p}::uuid`)[0]!.n).toBe(0)
    }
  })

  it('tenure: correcting a row that already ended stays quiet while the end is in the past and is refused once it would run again', async () => {
    const t = await brokenTenure('retired', { endedOn: await dayOffset(w.db.admin, -2) }, false)
    for (const set of ['ended_on = current_date - 1', 'ended_on = current_date - 3']) {
      expect(await refusal(() => sql(`UPDATE idt.tenure SET ${set} WHERE tenure_id = '${t.tenure}'`)), set).toBe('ok')
      expect(await originGrants(w.db.admin, { tenureId: t.tenure })).toHaveLength(0)
    }
    for (const set of ['ended_on = current_date', 'ended_on = current_date + 4', 'ended_on = NULL, end_reason = NULL']) {
      expect(await refusal(() => sql(`UPDATE idt.tenure SET ${set} WHERE tenure_id = '${t.tenure}'`)), set).toMatch(/^23514 seat_bundle_invalid/)
      expect(await originGrants(w.db.admin, { tenureId: t.tenure })).toHaveLength(0)
    }
  })

  // A membership in a group whose own member role no longer qualifies (the role is retired, privileged or owned by another unit).
  async function brokenMembership(how: 'retired' | 'privileged' | 'moved', window: { validUntil?: string } = {}) {
    const unit = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'group', `Brk${(n += 1)}`)
    const other = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'group', `Brk${(n += 1)}`)
    const key = crKey()
    await insertCustomRole(w.db.admin, w.db.customerId, key, { owner: unit, capabilityKeys: ['cal.event.manage'] })
    await w.db.admin`UPDATE idt.org_unit SET member_role_key = ${key} WHERE org_unit_id IN (${unit}::uuid, ${other}::uuid)`
    const personId = await person()
    const otherPerson = await person()
    const membership = await insertMembership(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: unit, personId, kind: 'initiative_member', voting: false, validFrom: await dayOffset(w.db.admin, -5), ...window })
    expect(await originGrants(w.db.admin, { membershipId: membership }).then(open)).toHaveLength(1)
    if (how === 'retired') await w.db.admin`UPDATE idt.role SET state = 'retired' WHERE role_key = ${key}`
    else if (how === 'privileged') await w.db.admin`UPDATE idt.role SET privileged = true WHERE role_key = ${key}`
    else await w.db.admin`UPDATE idt.role SET owner_org_unit_id = ${other}::uuid WHERE role_key = ${key}`
    return { key, unit, other, personId, otherPerson, membership }
  }

  const membershipEnds: [string, (m: string) => Promise<unknown>, boolean][] = [
    ['a planned end today', (m) => w.db.admin`UPDATE idt.membership SET valid_until = current_date, end_reason = 'resigned' WHERE membership_id = ${m}::uuid`, false],
    ['a planned end in a week', (m) => w.db.admin`UPDATE idt.membership SET valid_until = current_date + 7 WHERE membership_id = ${m}::uuid`, false],
    ['"end now"', (m) => w.db.admin`UPDATE idt.membership SET valid_until = current_date, end_reason = 'removed', ended_at = now() WHERE membership_id = ${m}::uuid`, false],
    ['a shorter planned end', (m) => w.db.admin`UPDATE idt.membership SET valid_until = current_date + 3 WHERE membership_id = ${m}::uuid`, true],
  ]
  for (const how of ['retired', 'privileged', 'moved'] as const) {
    it.each(membershipEnds)(`group membership whose role is ${how}: %s succeeds and leaves no live grant`, async (_label, end, hasEnd) => {
      const m = await brokenMembership(how, hasEnd ? { validUntil: await dayOffset(w.db.admin, 30) } : {})
      expect(await refusal(() => end(m.membership))).toBe('ok')
      const grants = await originGrants(w.db.admin, { membershipId: m.membership })
      expect(open(grants)).toHaveLength(0)
      expect(grants.map((g) => [g.state, g.revoke_reason])).toEqual([['revoked', 'origin_ended']])
    })
  }

  it.each([
    ['extending the end', (m: string) => w.db.admin`UPDATE idt.membership SET valid_until = current_date + 10 WHERE membership_id = ${m}::uuid`],
    ['removing the end', (m: string) => w.db.admin`UPDATE idt.membership SET valid_until = NULL WHERE membership_id = ${m}::uuid`],
  ])('group membership whose role is retired: %s is still refused with unit_member_role_invalid, and the live grant is kept', async (_label, change) => {
    const m = await brokenMembership('retired', { validUntil: await dayOffset(w.db.admin, 3) })
    expect(await refusal(() => change(m.membership))).toMatch(/^23514 unit_member_role_invalid/)
    expect(open(await originGrants(w.db.admin, { membershipId: m.membership }))).toHaveLength(1)
  })

  it('group membership whose role is retired: moving it (another person, another unit, another start) is refused even together with a shorter end', async () => {
    const m = await brokenMembership('retired', { validUntil: await dayOffset(w.db.admin, 10) })
    const shorter = 'valid_until = current_date + 2'
    for (const set of [`person_id = '${m.otherPerson}'`, `org_unit_id = '${m.other}'`, 'valid_from = valid_from - 1', 'valid_from = valid_from + 1']) {
      expect(await refusal(() => sql(`UPDATE idt.membership SET ${shorter}, ${set} WHERE membership_id = '${m.membership}'`)), set).toMatch(/^23514 unit_member_role_invalid/)
    }
    expect(open(await originGrants(w.db.admin, { membershipId: m.membership }))).toHaveLength(1)
  })

  it('group membership: an INSERT into a group whose role no longer qualifies is refused, with or without an end', async () => {
    const m = await brokenMembership('retired')
    for (const validUntil of [null, await dayOffset(w.db.admin, 3)]) {
      const p = await person()
      expect(await refusal(async () => insertMembership(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: m.unit, personId: p, kind: 'initiative_member', voting: false, validFrom: await dayOffset(w.db.admin, 0), validUntil }))).toMatch(/^23514 unit_member_role_invalid/)
      expect((await w.db.admin`SELECT count(*)::int AS n FROM idt.membership WHERE person_id = ${p}::uuid`)[0]!.n).toBe(0)
    }
  })

  // Pinned behaviour: an UPDATE that names a column but leaves the end as it was is "not later than before". On a row that already
  // has an end and whose role no longer qualifies it closes the grant without a replacement and does not raise (fail-closed:
  // no rights, never rights without a valid role). On an open row the same touch is refused, as before.
  it('a touch that leaves an existing end unchanged closes the grant quietly; the same touch of an open row is refused', async () => {
    const t = await brokenTenure('retired', { endedOn: await dayOffset(w.db.admin, 5) })
    expect(await refusal(() => w.db.admin`UPDATE idt.tenure SET starts_on = starts_on WHERE tenure_id = ${t.tenure}::uuid`)).toBe('ok')
    expect(open(await originGrants(w.db.admin, { tenureId: t.tenure }))).toHaveLength(0)
    const openTenure = await brokenTenure('retired')
    expect(await refusal(() => w.db.admin`UPDATE idt.tenure SET starts_on = starts_on WHERE tenure_id = ${openTenure.tenure}::uuid`)).toMatch(/^23514 seat_bundle_invalid/)
    expect(open(await originGrants(w.db.admin, { tenureId: openTenure.tenure }))).toHaveLength(1)

    const m = await brokenMembership('retired', { validUntil: await dayOffset(w.db.admin, 5) })
    expect(await refusal(() => w.db.admin`UPDATE idt.membership SET participation_kind = participation_kind WHERE membership_id = ${m.membership}::uuid`)).toBe('ok')
    expect(open(await originGrants(w.db.admin, { membershipId: m.membership }))).toHaveLength(0)
    const openMembership = await brokenMembership('retired')
    expect(await refusal(() => w.db.admin`UPDATE idt.membership SET participation_kind = participation_kind WHERE membership_id = ${openMembership.membership}::uuid`)).toMatch(/^23514 unit_member_role_invalid/)
    expect(open(await originGrants(w.db.admin, { membershipId: openMembership.membership }))).toHaveLength(1)
  })
})

// The key shape packages/rights accepts (isUnitMemberRoleKey: cr_ plus 12 hex digits) is the only shape of a group's own role:
// an office bundle or a free-form key owned by the group is refused even when it is an active, unprivileged body role.
describe('the key shape of a group\'s own member role', () => {
  it.each([
    ['an office bundle key', 'ofc_grp000000001'],
    ['a free-form key', 'garden_helpers'],
    ['cr_ with 11 hex digits', 'cr_abcdef01234'],
    ['cr_ with 13 hex digits', 'cr_abcdef0123456'],
    ['cr_ with a non-hex character', 'cr_abcdef01234g'],
  ])('%s owned by the group is refused with unit_member_role_invalid, and nothing is stored', async (_label, key) => {
    const u = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'group', `Shape${(n += 1)}`)
    await insertCustomRole(w.db.admin, w.db.customerId, key, { owner: u, capabilityKeys: ['cal.event.manage'] })
    await w.db.admin`UPDATE idt.org_unit SET member_role_key = ${key} WHERE org_unit_id = ${u}::uuid`
    const p = await person()
    const e = await insertMembership(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: u, personId: p, kind: 'initiative_member', voting: false, validFrom: '2026-01-01' }).then(
      () => 'ok',
      (x: { code?: string; message?: string }) => `${x.code} ${x.message}`,
    )
    expect(e).toMatch(/^23514 unit_member_role_invalid/)
    expect((await w.db.admin`SELECT count(*)::int AS n FROM idt.membership WHERE person_id = ${p}::uuid`)[0]!.n).toBe(0)
  })
})

// Review follow-up: a derived grant is the roster's, not the grant list's. A manual revoke would be undone silently by the
// next roster write (the derive triggers only look at OPEN grants, and the one writer always sets the dates), so the grant
// guard refuses it and names the way out: end the membership or tenure (origin_ended), or disable the person.
describe('a manual revoke of a derived grant is refused (it would come back with the next roster write)', () => {
  const manual = (grantId: string) =>
    w.db.admin`UPDATE idt.authz_grant SET state = 'revoked', revoked_at = now(), revoked_by_kind = 'operator', revoked_by = ${uuidv7()}::uuid, revoke_reason = 'manual', updated_by_kind = 'system', updated_by = NULL WHERE grant_id = ${grantId}::uuid`
  const withReason = (grantId: string, reason: string) =>
    w.db.admin`UPDATE idt.authz_grant SET state = 'revoked', revoked_at = now(), revoked_by_kind = 'system', revoked_by = NULL, revoke_reason = ${reason}, updated_by_kind = 'system', updated_by = NULL WHERE grant_id = ${grantId}::uuid`
  const outcome = async (p: Promise<unknown>): Promise<string> => {
    try {
      await p
      return 'ok'
    } catch (e) {
      const x = e as { code?: string; message?: string }
      return `${x.code}:${x.message}`
    }
  }
  const refusedToken = expect.stringMatching(/^23514:.*derived_grant_manual_revoke/)

  it('membership: the manual revoke is refused, the grant stays active, and a correction-shaped UPDATE leaves exactly one live grant', async () => {
    const p = await person()
    const m = await insertMembership(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: committee, personId: p, validFrom: await dayOffset(w.db.admin, -10) })
    const [g] = await originGrants(w.db.admin, { membershipId: m })
    expect(await mayRead(p, committee)).toBe(true)
    expect(await outcome(manual(g!.grant_id))).toEqual(refusedToken)
    expect((await originGrants(w.db.admin, { membershipId: m })).map((x) => [x.state, x.revoke_reason])).toEqual([['active', null]])
    // the shape of peopleOps.correctMembership: the SET list names both dates, whatever changed
    await w.db.admin`UPDATE idt.membership SET voting = false, valid_from = valid_from, valid_until = valid_until WHERE membership_id = ${m}::uuid`
    const after = await originGrants(w.db.admin, { membershipId: m })
    expect(after.filter((x) => x.state === 'active')).toHaveLength(1)
    expect(await mayRead(p, committee)).toBe(true)
  })

  it('membership: the legitimate closings still work (origin_ended by ending it, person_disabled, module_disabled)', async () => {
    const ended = await person()
    const mEnded = await insertMembership(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: committee, personId: ended, validFrom: await dayOffset(w.db.admin, -10) })
    await w.db.admin`UPDATE idt.membership SET valid_until = current_date, end_reason = 'removed', ended_at = now() WHERE membership_id = ${mEnded}::uuid`
    expect((await originGrants(w.db.admin, { membershipId: mEnded })).map((x) => [x.state, x.revoke_reason])).toEqual([['revoked', 'origin_ended']])
    expect(await mayRead(ended, committee)).toBe(false)

    for (const reason of ['person_disabled', 'module_disabled']) {
      const q = await person()
      const m = await insertMembership(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: committee, personId: q, validFrom: await dayOffset(w.db.admin, -10) })
      const [g] = await originGrants(w.db.admin, { membershipId: m })
      expect(await outcome(withReason(g!.grant_id, reason))).toBe('ok')
      expect((await originGrants(w.db.admin, { membershipId: m })).map((x) => [x.state, x.revoke_reason])).toEqual([['revoked', reason]])
    }
  })

  it('tenure: the manual revoke is refused, and a no-op UPDATE of the tenure leaves exactly one live grant', async () => {
    const p = await person()
    const t = await insertTenure(w.db.admin, w.db.customerId, { bodyId: w.bodyA, seatId: await freshSeat(), personId: p, startsOn: await dayOffset(w.db.admin, -5) })
    const [g] = await originGrants(w.db.admin, { tenureId: t })
    expect(await mayManage(p)).toBe(true)
    expect(await outcome(manual(g!.grant_id))).toEqual(refusedToken)
    expect((await originGrants(w.db.admin, { tenureId: t })).map((x) => [x.state, x.revoke_reason])).toEqual([['active', null]])
    await w.db.admin`UPDATE idt.tenure SET starts_on = starts_on WHERE tenure_id = ${t}::uuid`
    expect((await originGrants(w.db.admin, { tenureId: t })).filter((x) => x.state === 'active')).toHaveLength(1)
    expect(await mayManage(p)).toBe(true)
  })

  it('tenure: "end now" (origin_ended) still closes the grant', async () => {
    const p = await person()
    const t = await insertTenure(w.db.admin, w.db.customerId, { bodyId: w.bodyA, seatId: await freshSeat(), personId: p, startsOn: await dayOffset(w.db.admin, -5) })
    await w.db.admin`UPDATE idt.tenure SET ended_on = current_date, end_reason = 'resigned', ended_at = now() WHERE tenure_id = ${t}::uuid`
    expect((await originGrants(w.db.admin, { tenureId: t })).map((x) => [x.state, x.revoke_reason])).toEqual([['revoked', 'origin_ended']])
    expect(await mayManage(p)).toBe(false)
  })
})

/** A seat of the committee with the office bundle (single holder: one tenure at a time). */
async function freshSeat(graceDays?: number): Promise<string> {
  return insertSeat(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: committee, conferredRoleKey: OFFICE, ...(graceDays !== undefined ? { graceDays } : {}) })
}
