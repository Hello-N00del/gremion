// U1 follow-up: a derived grant (membership_default, seat_tenure) belongs to its roster row. The grant service must therefore
//  - close every NON-derived open grant on revoke-all and leave the derived ones open, without failing the call;
//  - answer a typed refusal (409), never a raw database error, when a single derived grant is revoked, or the last council admin.
// Authority and inclusion checks stay as strict as before, and a caller without authority learns nothing about the target.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { GrantError } from '../../src/authz/errors.ts'
import { revokeAllForPerson, revokeGrant, type GrantDeps, type Granter } from '../../src/authz/grants.ts'
import { uuidv7 } from './db.ts'
import { buildWorld, dayOffset, insertCustomRole, insertMembership, insertOrgUnit, insertSeat, insertTenure, makeRegistry, originGrants, seedGrant, type World } from './world.ts'

let w: World
let committee: string
const OFFICE = 'ofc_revokederiv1'
const reg = makeRegistry(['publishing', 'votes', 'board', 'calendar', 'finance'])
const deps: GrantDeps = { enabledModules: reg.read }
const NOW = () => Math.floor(Date.now() / 1000)
const claims = (sub: string): Granter => ({ kind: 'person', claims: { sub, acr: 'loa2', auth_time: NOW() - 10 } })
const operator = (): Granter => ({ kind: 'operator', operatorId: uuidv7() })
const refused = async (p: Promise<unknown>): Promise<GrantError> => {
  try {
    await p
  } catch (e) {
    if (e instanceof GrantError) return e
    throw e
  }
  throw new Error('expected a GrantError, the call succeeded')
}
const stateOf = async (id: string) => (await w.db.admin<{ state: string }[]>`SELECT state FROM idt.authz_grant WHERE grant_id = ${id}::uuid`)[0]!.state
const revokedEvents = async (personId: string) =>
  Number((await w.db.admin`SELECT count(*)::int AS n FROM idt.outbox WHERE event_type = 'de.gremion.idt.grant.revoked.v1' AND data->>'subject_person_id' = ${personId}`)[0]!.n)

beforeAll(async () => {
  w = await buildWorld('revokederived', undefined, ['ca', 'bodyb', 'nobody'])
  committee = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'committee', 'Haushalt')
  await insertCustomRole(w.db.admin, w.db.customerId, OFFICE, { owner: committee, capabilityKeys: ['cal.event.manage'] })
  await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.verwaltung, personId: w.persons.ca!, key: 'council_admin' })
  await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyB, personId: w.persons.bodyb!, key: 'body_admin' })
  await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyA, personId: w.persons.nobody!, key: 'member' })
})
afterAll(async () => {
  await w?.db.close()
})

let n = 0
/** A fresh person with a live membership of the committee (derived grant) and, optionally, a directly issued privileged grant. */
async function target(o: { direct?: boolean; tenure?: boolean } = {}) {
  const p = uuidv7()
  n += 1
  await w.db.admin`
    INSERT INTO idt.person (person_id, customer_id, idp_subject, display_name, email, account_state, pseudonym, activated_at, created_by_kind, updated_by_kind)
    VALUES (${p}::uuid, ${w.db.customerId}::uuid, ${'sub-rd-' + n}, ${'rd' + n}, ${'rd' + n + '@example.test'}, 'active', ${'p-' + p}, now(), 'system', 'system')`
  const membership = await insertMembership(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: committee, personId: p, validFrom: await dayOffset(w.db.admin, -10) })
  const derived = (await originGrants(w.db.admin, { membershipId: membership }))[0]!.grant_id
  let tenureGrant: string | undefined
  if (o.tenure) {
    const seat = await insertSeat(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: committee, conferredRoleKey: OFFICE })
    const tenure = await insertTenure(w.db.admin, w.db.customerId, { bodyId: w.bodyA, seatId: seat, personId: p, startsOn: await dayOffset(w.db.admin, -5) })
    tenureGrant = (await originGrants(w.db.admin, { tenureId: tenure }))[0]!.grant_id
  }
  const direct = o.direct === false ? undefined : await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyA, personId: p, key: 'body_admin' })
  return { p, derived, direct, tenureGrant }
}

describe('revoke-all closes what is not derived and leaves the derived grants open', () => {
  it('a live membership AND a directly issued privileged grant: the direct grant is closed, the derived one stays, the call does not fail', async () => {
    const t = await target()
    const r = await revokeAllForPerson(w.db.app, deps, w.db.customerId, claims('sub-ca'), t.p)
    expect(r.closed.map((g) => g.grant_id)).toEqual([t.direct])
    expect(r.closed.every((g) => g.state === 'revoked')).toBe(true)
    expect(r.remainingDerived.map((g) => g.grant_id)).toEqual([t.derived])
    expect(await stateOf(t.direct!)).toBe('revoked')
    expect(await stateOf(t.derived)).toBe('active')
    expect(await revokedEvents(t.p)).toBe(1)
  })

  it('a seat_tenure grant is derived too: it is left open and reported as remaining', async () => {
    const t = await target({ tenure: true })
    const r = await revokeAllForPerson(w.db.app, deps, w.db.customerId, claims('sub-ca'), t.p)
    expect(r.closed.map((g) => g.grant_id)).toEqual([t.direct])
    expect(r.remainingDerived.map((g) => g.grant_id).sort()).toEqual([t.derived, t.tenureGrant!].sort())
    expect(await stateOf(t.tenureGrant!)).toBe('active')
    expect(await revokedEvents(t.p)).toBe(1)
  })

  it('a person holding derived grants only: nothing to close, nothing fails, the derived grants are reported as remaining', async () => {
    const t = await target({ direct: false })
    const r = await revokeAllForPerson(w.db.app, deps, w.db.customerId, claims('sub-ca'), t.p)
    expect(r.closed).toEqual([])
    expect(r.remainingDerived.map((g) => g.grant_id)).toEqual([t.derived])
    expect(await stateOf(t.derived)).toBe('active')
    expect(await revokedEvents(t.p)).toBe(0)
  })

  it('an operator closes the direct grant the same way', async () => {
    const t = await target()
    const r = await revokeAllForPerson(w.db.app, deps, w.db.customerId, operator(), t.p)
    expect(r.closed.map((g) => g.grant_id)).toEqual([t.direct])
    expect(r.remainingDerived.map((g) => g.grant_id)).toEqual([t.derived])
  })

  it('a caller without grant authority gets the same refusal whatever the target holds, and nothing changes', async () => {
    const withBoth = await target()
    const derivedOnly = await target({ direct: false })
    const none = uuidv7()
    const a = await refused(revokeAllForPerson(w.db.app, deps, w.db.customerId, claims('sub-nobody'), withBoth.p))
    const b = await refused(revokeAllForPerson(w.db.app, deps, w.db.customerId, claims('sub-nobody'), derivedOnly.p))
    const c = await refused(revokeAllForPerson(w.db.app, deps, w.db.customerId, claims('sub-nobody'), none))
    expect([a.code, a.status, a.message]).toEqual(['forbidden', 403, b.message])
    expect([b.code, b.status, b.message]).toEqual([c.code, c.status, c.message])
    expect(await stateOf(withBoth.direct!)).toBe('active')
    expect(await stateOf(withBoth.derived)).toBe('active')
  })

  it('a caller whose authority does not reach the body of a derived grant is not told about it', async () => {
    const t = await target({ direct: false })
    const r = await revokeAllForPerson(w.db.app, deps, w.db.customerId, claims('sub-bodyb'), t.p)
    expect(r.closed).toEqual([])
    expect(r.remainingDerived).toEqual([])
    expect(await stateOf(t.derived)).toBe('active')
  })

  it('a closable grant outside the caller\'s authority still refuses the whole call, and nothing is closed', async () => {
    const t = await target({ direct: false })
    const own = await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyA, personId: t.p, key: 'chair' })
    const e = await refused(revokeAllForPerson(w.db.app, deps, w.db.customerId, claims('sub-bodyb'), t.p))
    expect([e.code, e.status]).toEqual(['forbidden', 403])
    expect(await stateOf(own)).toBe('active')
    expect(await stateOf(t.derived)).toBe('active')
  })
})

describe('revoking a single derived grant is a typed 409, not a database error', () => {
  it.each([
    ['a membership_default grant', false],
    ['a seat_tenure grant', true],
  ])('%s: GrantError derived_grant (409), the grant stays active, no event', async (_label, viaTenure) => {
    const t = await target({ direct: false, tenure: viaTenure })
    const id = viaTenure ? t.tenureGrant! : t.derived
    // a person's inclusion rule knows the catalogue's roles only, so the office bundle of a tenure is exercised by the operator
    for (const who of viaTenure ? [operator()] : [claims('sub-ca'), operator()]) {
      const e = await refused(revokeGrant(w.db.app, deps, w.db.customerId, who, id))
      expect([e.code, e.status]).toEqual(['derived_grant', 409])
    }
    expect(await stateOf(id)).toBe('active')
    expect(await revokedEvents(t.p)).toBe(0)
  })

  it('a caller without authority gets the authority refusal, not the derived-grant one', async () => {
    const t = await target({ direct: false })
    const e = await refused(revokeGrant(w.db.app, deps, w.db.customerId, claims('sub-nobody'), t.derived))
    expect([e.code, e.status]).toEqual(['forbidden', 403])
  })

  it('an already closed derived grant is not_open, as every closed grant is', async () => {
    const t = await target({ direct: false })
    await w.db.admin`UPDATE idt.membership SET valid_until = current_date, end_reason = 'removed', ended_at = now() WHERE person_id = ${t.p}::uuid`
    expect(await stateOf(t.derived)).toBe('revoked')
    const e = await refused(revokeGrant(w.db.app, deps, w.db.customerId, claims('sub-ca'), t.derived))
    expect([e.code, e.status]).toEqual(['not_open', 409])
  })
})

describe('the last council admin is a typed 409 on both revoke paths', () => {
  it('revoking the only council admin grant is GrantError last_council_admin and the grant stays active', async () => {
    const [g] = await w.db.admin<{ grant_id: string }[]>`SELECT grant_id::text FROM idt.authz_grant WHERE subject_person_id = ${w.persons.ca!}::uuid AND role_key = 'council_admin'`
    const e = await refused(revokeGrant(w.db.app, deps, w.db.customerId, operator(), g!.grant_id))
    expect([e.code, e.status]).toEqual(['last_council_admin', 409])
    expect(await stateOf(g!.grant_id)).toBe('active')
  })

  it('the same through revoke-all: nothing is closed', async () => {
    const e = await refused(revokeAllForPerson(w.db.app, deps, w.db.customerId, operator(), w.persons.ca!))
    expect([e.code, e.status]).toEqual(['last_council_admin', 409])
    expect((await w.db.admin`SELECT count(*)::int AS n FROM idt.authz_grant WHERE subject_person_id = ${w.persons.ca!}::uuid AND state = 'active'`)[0]!.n).toBe(1)
  })
})
