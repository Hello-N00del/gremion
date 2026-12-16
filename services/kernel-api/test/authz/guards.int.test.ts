// U1 (usermgmt, Review Focus 3): the database-level guards of migrations authz/0007 and authz/0009. Every refusal
// is asserted by its stable token in the message (check_violation, the house style of every guard: grants.ts maps
// 23514 to a clean GrantError), and every refusal sits beside the neighbouring case that must still succeed, so a
// guard that refuses everything (or nothing) cannot pass.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Sql } from '@gremion/db'
import { buildWorld, insertCustomRole, insertOrgUnit, insertSeat, seedGrant, type World } from './world.ts'

const STATUTE = ['gov.vote.cast', 'gov.quorum.count', 'gov.office.hold', 'gov.portfolio.hold']

let w: World
let u1: string
let u2: string
beforeAll(async () => {
  w = await buildWorld('guards')
  // the catalogue sync of buildWorld flags the four statute keys (U4); nothing is set by hand
  u1 = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'committee', 'Haushalt')
  u2 = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'committee', 'Kultur')
})
afterAll(async () => {
  await w?.db.close()
})

/** 'ok' or the message of the refusal, with its SQLSTATE. */
const outcome = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p
    return 'ok'
  } catch (e) {
    const x = e as { code?: string; message?: string }
    return `${x.code}:${x.message}`
  }
}
const refused = (token: string) => expect.stringMatching(new RegExp(`^23514:.*${token}`))

describe('statute-bound rights are never carried by a role or a per-person grant', () => {
  it('the flag is data: the four keys are statute_bound, everything else is not', async () => {
    const r = await w.db.admin<{ capability_key: string }[]>`SELECT capability_key FROM idt.capability WHERE statute_bound ORDER BY capability_key`
    expect(r.map((x) => x.capability_key)).toEqual([...STATUTE].sort())
  })

  it('a customer-defined role with a statute-bound key is refused, one without is accepted', async () => {
    expect(await outcome(insertCustomRole(w.db.admin, w.db.customerId, 'cr_aaaaaaaaaaaa', { capabilityKeys: ['gov.vote.cast'] }))).toEqual(refused('statute_bound_refused'))
    expect(await outcome(insertCustomRole(w.db.admin, w.db.customerId, 'cr_bbbbbbbbbbbb', { capabilityKeys: ['gov.nonpublic.read'] }))).toBe('ok')
  })

  it('a vendor role cannot gain a statute-bound key either (EVERY role, vendor ones included)', async () => {
    const add = (key: string) => w.db.admin`UPDATE idt.role SET capability_keys = array_append(capability_keys, ${key}) WHERE role_key = 'chair'`
    expect(await outcome(add('gov.vote.cast'))).toEqual(refused('statute_bound_refused'))
    expect(await outcome(add('gov.office.hold'))).toEqual(refused('statute_bound_refused'))
    expect(await outcome(w.db.admin`UPDATE idt.role SET capability_keys = array_append(capability_keys, 'brd.card.own') WHERE role_key = 'chair'`)).toBe('ok')
    // an UPDATE that leaves capability_keys alone never trips the guard, whatever the row carries today
    expect(await outcome(w.db.admin`UPDATE idt.role SET label_en = 'Chair person' WHERE role_key = 'member'`)).toBe('ok')
  })

  it('an UPDATE that REMOVES a statute-bound key is accepted (the catalogue sync of U4 relies on it)', async () => {
    // the role as catalogue 1.1.0 left it: the four keys written back by the owner with the guard switched off for this statement
    await w.db.admin`ALTER TABLE idt.role DISABLE TRIGGER role_statute_bound_trg`
    try {
      await w.db.admin`UPDATE idt.role SET capability_keys = capability_keys || ${w.db.admin.array(STATUTE)}::text[] WHERE role_key = 'member'`
    } finally {
      await w.db.admin`ALTER TABLE idt.role ENABLE TRIGGER role_statute_bound_trg`
    }
    const before = await w.db.admin<{ capability_keys: string[] }[]>`SELECT capability_keys FROM idt.role WHERE role_key = 'member'`
    expect(STATUTE.some((k) => before[0]!.capability_keys.includes(k))).toBe(true)
    const kept = before[0]!.capability_keys.filter((k) => !STATUTE.includes(k))
    expect(await outcome(w.db.admin`UPDATE idt.role SET capability_keys = ${w.db.admin.array(kept)}::text[] WHERE role_key = 'member'`)).toBe('ok')
  })

  it('a capability grant of a statute-bound key is refused, of any other key it is accepted', async () => {
    const grant = (key: string) => seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyA, personId: w.persons.alice!, kind: 'capability', key })
    expect(await outcome(grant('gov.office.hold'))).toEqual(refused('statute_bound_refused'))
    expect(await outcome(grant('gov.vote.cast'))).toEqual(refused('statute_bound_refused'))
    expect(await outcome(grant('gov.nonpublic.read'))).toBe('ok')
  })
})

describe('membership-derived roles come from the roster only', () => {
  const grant = (key: string, source: string) =>
    seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyA, personId: w.persons.bob!, key, source, granterKind: source === 'customer_admin' ? 'person' : 'operator' })

  it.each(['member', 'helper', 'initiative_member', 'initiative_lead'])('a customer_admin-source grant of %s is refused', async (key) => {
    expect(await outcome(grant(key, 'customer_admin'))).toEqual(refused('statute_bound_refused'))
  })

  it('the same roles through a different source, and other roles through customer_admin, are accepted', async () => {
    expect(await outcome(grant('member', 'control_panel'))).toBe('ok')
    expect(await outcome(grant('chair', 'customer_admin'))).toBe('ok')
    expect(await outcome(grant('body_admin', 'customer_admin'))).toBe('ok')
  })
})

describe('a role owned by one committee is held for that committee only', () => {
  beforeAll(async () => {
    await insertCustomRole(w.db.admin, w.db.customerId, 'cr_owned0000001', { owner: u1, capabilityKeys: ['gov.nonpublic.read'] })
  })
  const grant = (resource?: { kind: string; id: string }) =>
    seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyA, personId: w.persons.admin!, key: 'cr_owned0000001', ...(resource ? { resource } : {}) })

  it('a grant with another unit, with a non-unit resource or with no resource is refused', async () => {
    expect(await outcome(grant({ kind: 'org_unit', id: u2 }))).toEqual(refused('role_owner_scope'))
    expect(await outcome(grant({ kind: 'meeting', id: u1 }))).toEqual(refused('role_owner_scope'))
    expect(await outcome(grant())).toEqual(refused('role_owner_scope'))
  })
  it('a grant for the owner committee is accepted, and an unowned role needs no resource', async () => {
    expect(await outcome(grant({ kind: 'org_unit', id: u1 }))).toBe('ok')
    expect(await outcome(seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyA, personId: w.persons.admin!, key: 'chair' }))).toBe('ok')
  })
})

describe('an office bundle must be a body-scoped, active role owned by the seat\'s committee', () => {
  beforeAll(async () => {
    await insertCustomRole(w.db.admin, w.db.customerId, 'ofc_u1u1u1u1u1u1', { owner: u1 })
    await insertCustomRole(w.db.admin, w.db.customerId, 'ofc_retired00001', { owner: u1, state: 'retired' })
    await insertCustomRole(w.db.admin, w.db.customerId, 'ofc_customer0001', { owner: u1, scopeLevel: 'customer' })
    await insertCustomRole(w.db.admin, w.db.customerId, 'ofc_unowned00001')
  })
  const seat = (orgUnitId: string | null, conferredRoleKey: string | null) => insertSeat(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId, conferredRoleKey })

  it('a role owned by another unit is refused, the owner unit accepts it', async () => {
    expect(await outcome(seat(u2, 'ofc_u1u1u1u1u1u1'))).toEqual(refused('seat_bundle_invalid'))
    expect(await outcome(seat(u1, 'ofc_u1u1u1u1u1u1'))).toBe('ok')
  })
  it('an unknown, retired, customer-scoped or unowned role is refused', async () => {
    for (const key of ['ofc_doesnotexist1', 'ofc_retired00001', 'ofc_customer0001', 'ofc_unowned00001']) {
      expect(await outcome(seat(u1, key))).toEqual(refused('seat_bundle_invalid'))
    }
  })
  it('a seat without a conferred role needs no bundle', async () => {
    expect(await outcome(seat(u1, null))).toBe('ok')
    expect(await outcome(seat(null, null))).toBe('ok')
  })
  it('re-pointing an existing seat is checked the same way', async () => {
    const s = await seat(u2, null)
    expect(await outcome(w.db.admin`UPDATE idt.seat SET conferred_role_key = 'ofc_u1u1u1u1u1u1' WHERE seat_id = ${s}::uuid`)).toEqual(refused('seat_bundle_invalid'))
    // an update of another column leaves the guard alone
    expect(await outcome(w.db.admin`UPDATE idt.seat SET title = 'Schriftfuehrung' WHERE seat_id = ${s}::uuid`)).toBe('ok')
  })
  it('moving a seat to another committee is checked against its bundle too', async () => {
    const s = await seat(u1, 'ofc_u1u1u1u1u1u1')
    expect(await outcome(w.db.admin`UPDATE idt.seat SET org_unit_id = ${u2}::uuid WHERE seat_id = ${s}::uuid`)).toEqual(refused('seat_bundle_invalid'))
    expect(await outcome(w.db.admin`UPDATE idt.seat SET org_unit_id = ${u1}::uuid WHERE seat_id = ${s}::uuid`)).toBe('ok')
    const bare = await seat(u1, null)
    expect(await outcome(w.db.admin`UPDATE idt.seat SET org_unit_id = ${u2}::uuid WHERE seat_id = ${bare}::uuid`)).toBe('ok')
  })
})

describe('the last council admin', () => {
  let c: World
  beforeAll(async () => {
    c = await buildWorld('lastadmin', undefined, ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8', 'a9'])
  })
  afterAll(async () => {
    await c?.db.close()
  })

  const admin = (who: string) => seedGrant(c.db.admin, c.db.customerId, { bodyId: c.verwaltung, personId: c.persons[who]!, key: 'council_admin' })
  const revoke = (grantId: string, reason: string, sql: Sql = c.db.admin) =>
    sql`UPDATE idt.authz_grant SET state = 'revoked', revoked_at = now(), revoked_by_kind = 'system', revoked_by = NULL, revoke_reason = ${reason}, updated_by_kind = 'system', updated_by = NULL WHERE grant_id = ${grantId}::uuid`
  const erase = (who: string) =>
    c.db.admin`UPDATE idt.person SET account_state = 'erased', erased_at = now(), erasure_trigger_kind = 'admin_erasure', display_name = NULL, email = NULL, idp_subject = NULL WHERE person_id = ${c.persons[who]!}::uuid`
  const disable = (who: string) => c.db.admin`UPDATE idt.person SET account_state = 'disabled', disabled_at = now() WHERE person_id = ${c.persons[who]!}::uuid`

  it('revoking the only council_admin grant by hand is refused; with a second holder it succeeds', async () => {
    const g1 = await admin('a1')
    expect(await outcome(revoke(g1, 'manual'))).toEqual(refused('last_council_admin'))
    const g2 = await admin('a2')
    expect(await outcome(revoke(g1, 'manual'))).toBe('ok')
    // a2 is now the last one
    expect(await outcome(revoke(g2, 'manual'))).toEqual(refused('last_council_admin'))
  })

  it('person_disabled revokes are refused for the last admin too (the first wording let them through)', async () => {
    const live = await c.db.admin`SELECT grant_id::text FROM idt.authz_grant WHERE state = 'active' AND role_key = 'council_admin'`
    expect(live.length).toBe(1)
    expect(await outcome(revoke(live[0]!.grant_id as string, 'person_disabled'))).toEqual(refused('last_council_admin'))
  })

  it('the person moving to disabled or erased is refused while it holds the last live council_admin grant', async () => {
    // a2 is the only holder from the test above
    expect(await outcome(disable('a2'))).toEqual(refused('last_council_admin'))
    expect(await outcome(erase('a2'))).toEqual(refused('last_council_admin'))
    const row = await c.db.admin`SELECT account_state FROM idt.person WHERE person_id = ${c.persons.a2!}::uuid`
    expect(row[0]!.account_state).toBe('active')
  })

  it('with another active holder all of it succeeds, and the next-to-last is guarded again', async () => {
    const g3 = await admin('a3')
    expect(await outcome(disable('a2'))).toBe('ok')
    // a2 is disabled and no longer counts: a3 is the last live admin
    expect(await outcome(revoke(g3, 'manual'))).toEqual(refused('last_council_admin'))
    expect(await outcome(erase('a3'))).toEqual(refused('last_council_admin'))
  })

  it('origin_ended and module_disabled revokes never raise', async () => {
    const solo = await buildWorld('lastadmin2', undefined, ['s1', 's2'])
    try {
      const g = await seedGrant(solo.db.admin, solo.db.customerId, { bodyId: solo.verwaltung, personId: solo.persons.s1!, key: 'council_admin' })
      expect(await outcome(revoke(g, 'origin_ended', solo.db.admin))).toBe('ok')
      const g2 = await seedGrant(solo.db.admin, solo.db.customerId, { bodyId: solo.verwaltung, personId: solo.persons.s2!, key: 'council_admin' })
      expect(await outcome(revoke(g2, 'module_disabled', solo.db.admin))).toBe('ok')
    } finally {
      await solo.db.close()
    }
  })

  it('expiry by valid_until never raises', async () => {
    const e = await buildWorld('lastadmin3', undefined, ['e1'])
    try {
      const g = await seedGrant(e.db.admin, e.db.customerId, {
        bodyId: e.verwaltung,
        personId: e.persons.e1!,
        key: 'council_admin',
        validFrom: new Date(Date.now() - 2 * 86_400_000).toISOString(),
        validUntil: new Date(Date.now() - 3_600_000).toISOString(),
      })
      expect(await outcome(e.db.admin`UPDATE idt.authz_grant SET state = 'expired', updated_by_kind = 'system', updated_by = NULL WHERE grant_id = ${g}::uuid`)).toBe('ok')
    } finally {
      await e.db.close()
    }
  })

  it('a council_admin grant that names a unit is not customer-wide authority: it neither keeps the last admin in place nor is itself guarded', async () => {
    const r = await buildWorld('lastadmin5', undefined, ['r1', 'r2'])
    try {
      const unit = await insertOrgUnit(r.db.admin, r.db.customerId, r.verwaltung, 'committee', 'Einheit')
      const standing = await seedGrant(r.db.admin, r.db.customerId, { bodyId: r.verwaltung, personId: r.persons.r1!, key: 'council_admin' })
      const scoped = await seedGrant(r.db.admin, r.db.customerId, { bodyId: r.verwaltung, personId: r.persons.r2!, key: 'council_admin', resource: { kind: 'org_unit', id: unit } })
      const rev = (id: string) => revoke(id, 'manual', r.db.admin)
      // the unit-scoped holder does not count as a remaining admin: the standing one is still the last
      expect(await outcome(rev(standing))).toEqual(refused('last_council_admin'))
      expect(await outcome(r.db.admin`UPDATE idt.person SET account_state = 'disabled', disabled_at = now() WHERE person_id = ${r.persons.r1!}::uuid`)).toEqual(refused('last_council_admin'))
      expect(
        await outcome(r.db.admin`UPDATE idt.person SET account_state = 'erased', erased_at = now(), erasure_trigger_kind = 'admin_erasure', display_name = NULL, email = NULL, idp_subject = NULL WHERE person_id = ${r.persons.r1!}::uuid`),
      ).toEqual(refused('last_council_admin'))
      // revoking the unit-scoped grant is not guarded (it was never customer-wide authority); the standing admin stays
      expect(await outcome(rev(scoped))).toBe('ok')
    } finally {
      await r.db.close()
    }
    // with no standing admin at all, a unit-scoped holder is simply not guarded: it is neither the last admin nor counted
    const only = await buildWorld('lastadmin6', undefined, ['o1'])
    try {
      const unit = await insertOrgUnit(only.db.admin, only.db.customerId, only.verwaltung, 'committee', 'Einheit')
      await seedGrant(only.db.admin, only.db.customerId, { bodyId: only.verwaltung, personId: only.persons.o1!, key: 'council_admin', resource: { kind: 'org_unit', id: unit } })
      expect(await outcome(only.db.admin`UPDATE idt.person SET account_state = 'disabled', disabled_at = now() WHERE person_id = ${only.persons.o1!}::uuid`)).toBe('ok')
    } finally {
      await only.db.close()
    }
  })

  it('a council_admin grant outside the verwaltung, or a grant whose holder is not a council admin, is not guarded', async () => {
    const g = await seedGrant(c.db.admin, c.db.customerId, { bodyId: c.bodyA, personId: c.persons.a4!, key: 'council_admin' })
    expect(await outcome(revoke(g, 'manual'))).toBe('ok')
    const m = await seedGrant(c.db.admin, c.db.customerId, { bodyId: c.bodyA, personId: c.persons.a5!, key: 'member' })
    expect(await outcome(revoke(m, 'manual'))).toBe('ok')
    expect(await outcome(disable('a5'))).toBe('ok')
  })

  it('two concurrent revokes of the last two admins cannot both succeed (the check is serialised)', async () => {
    const w2 = await buildWorld('lastadmin4', undefined, ['x1', 'x2'])
    try {
      const g1 = await seedGrant(w2.db.admin, w2.db.customerId, { bodyId: w2.verwaltung, personId: w2.persons.x1!, key: 'council_admin' })
      const g2 = await seedGrant(w2.db.admin, w2.db.customerId, { bodyId: w2.verwaltung, personId: w2.persons.x2!, key: 'council_admin' })
      const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
      let firstDone!: () => void
      const firstRevoked = new Promise<void>((r) => (firstDone = r))
      const t1 = w2.db.admin.begin(async (tx) => {
        await revoke(g1, 'manual', tx as unknown as Sql)
        firstDone()
        await sleep(700)
      })
      const t2 = (async () => {
        await firstRevoked
        return outcome(w2.db.admin.begin(async (tx) => revoke(g2, 'manual', tx as unknown as Sql)))
      })()
      const [, second] = await Promise.all([t1, t2])
      expect(second).toEqual(refused('last_council_admin'))
      const left = await w2.db.admin`SELECT count(*)::int AS n FROM idt.authz_grant WHERE state = 'active' AND role_key = 'council_admin'`
      expect(left[0]!.n).toBe(1)
    } finally {
      await w2.db.close()
    }
  })
})
