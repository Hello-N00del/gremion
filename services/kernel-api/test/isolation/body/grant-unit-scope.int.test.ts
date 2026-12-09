// TASK-115 (TRD-068, TRD-091): a role grant that names a resource (held for one unit) reaches that unit and nothing
// else. The grant service must not count it as a role the person holds for the whole body or customer: neither to
// ISSUE a grant under that role nor to REVOKE a grant that role includes. Every refusal is paired with the twin
// who holds only the standing role and with the standing holder who is allowed.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { GrantError } from '../../../src/authz/errors.ts'
import { issueGrant, revokeAllForPerson, revokeGrant, type GrantDeps, type Granter } from '../../../src/authz/grants.ts'
import { buildWorld, makeRegistry, seedGrant, type World } from '../../authz/world.ts'
import { insertOrgUnit } from './harness.ts'

let w: World
const reg = makeRegistry(['publishing', 'votes', 'board', 'calendar', 'finance'])
const deps: GrantDeps = { enabledModules: reg.read }
const NOW = () => Math.floor(Date.now() / 1000)
const claims = (sub: string): Granter => ({ kind: 'person', claims: { sub, acr: 'loa2', auth_time: NOW() - 10 } })
const refused = async (p: Promise<unknown>): Promise<GrantError> => {
  try {
    await p
  } catch (e) {
    if (e instanceof GrantError) return e
    throw e
  }
  throw new Error('expected a GrantError, the call succeeded')
}
const count = async () => Number((await w.db.admin`SELECT count(*)::int AS n FROM idt.authz_grant`)[0]!.n)
const stateOf = async (id: string) => (await w.db.admin<{ state: string }[]>`SELECT state FROM idt.authz_grant WHERE grant_id = ${id}::uuid`)[0]!.state

beforeAll(async () => {
  w = await buildWorld('gunit', undefined, ['mixed', 'itonly', 'caboth', 'target', 'victim'])
  const vUnit = await insertOrgUnit(w.db.admin, w.db.customerId, w.verwaltung, 'Verwaltungseinheit')
  const g = (who: string, key: string, o: Record<string, unknown> = {}) => seedGrant(w.db.admin, w.db.customerId, { bodyId: w.verwaltung, personId: w.persons[who]!, key, ...o })
  // mixed: a standing it_admin plus a council_admin held for ONE unit only
  await g('mixed', 'it_admin')
  await g('mixed', 'council_admin', { resource: { kind: 'org_unit', id: vUnit } })
  // itonly: the standing it_admin alone (the twin)
  await g('itonly', 'it_admin')
  // caboth: a standing council_admin (the person who may do it)
  await g('caboth', 'council_admin')
}, 240_000)
afterAll(async () => {
  await Promise.allSettled([w?.db.close()])
})

const req = (o: Record<string, unknown> = {}) => ({ bodyId: w.verwaltung, subjectPersonId: w.persons.target!, grantKind: 'role' as const, key: 'council_admin', granterRole: 'council_admin', ...o })

describe('issue: a role held for one unit is not a role held', () => {
  it('a unit-scoped council_admin plus a standing it_admin cannot issue council_admin, 403 with 0 rows; the it_admin-only twin is refused the same way', async () => {
    const before = await count()
    for (const sub of ['sub-mixed', 'sub-itonly']) {
      const e = await refused(issueGrant(w.db.app, deps, w.db.customerId, claims(sub), req()))
      expect([e.code, e.status]).toEqual(['granter_role_mismatch', 403])
    }
    expect(await count()).toBe(before)
  })
  it('allow twins: the standing council_admin issues it (201); the mixed person still issues what the standing it_admin carries', async () => {
    const g = await issueGrant(w.db.app, deps, w.db.customerId, claims('sub-caboth'), req())
    expect([g.state, g.role_key, g.body_id]).toEqual(['active', 'council_admin', w.verwaltung])
    const m = await issueGrant(w.db.app, deps, w.db.customerId, claims('sub-mixed'), req({ key: 'member', bodyId: w.bodyB, granterRole: 'it_admin' }))
    expect([m.state, m.role_key]).toEqual(['active', 'member'])
  })
})

describe('revoke: a role held for one unit does not include what a council_admin grant carries', () => {
  const seedVictim = async () => seedGrant(w.db.admin, w.db.customerId, { bodyId: w.verwaltung, personId: w.persons.victim!, key: 'council_admin' })

  it('a unit-scoped council_admin plus a standing it_admin cannot revoke a council_admin grant: 403, the grant stays active; the it_admin-only twin is refused the same way', async () => {
    const id = await seedVictim()
    for (const sub of ['sub-mixed', 'sub-itonly']) {
      const e = await refused(revokeGrant(w.db.app, deps, w.db.customerId, claims(sub), id))
      expect([e.code, e.status]).toEqual(['granter_role_mismatch', 403])
    }
    expect(await stateOf(id)).toBe('active')
    expect((await revokeGrant(w.db.app, deps, w.db.customerId, claims('sub-caboth'), id)).state).toBe('revoked')
  })
  it('the same through revoke-all: nothing is closed for the mixed person, the standing council_admin closes it', async () => {
    const id = await seedVictim()
    const e = await refused(revokeAllForPerson(w.db.app, deps, w.db.customerId, claims('sub-mixed'), w.persons.victim!))
    expect([e.code, e.status]).toEqual(['granter_role_mismatch', 403])
    expect(await stateOf(id)).toBe('active')
    const closed = await revokeAllForPerson(w.db.app, deps, w.db.customerId, claims('sub-caboth'), w.persons.victim!)
    expect(closed.map((r) => r.grant_id)).toContain(id)
  })
})
