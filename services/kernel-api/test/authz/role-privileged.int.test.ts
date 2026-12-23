// The grant service and retireRole ask the one rule (catalogue.ts privilegedRole): a customer-defined role whose keys hold a privileged right
// asks for the fresh step-up to be issued, revoked and retired, with the flag of its row set or not. Real PG18 kernel database.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { issueGrant, revokeGrant, type GrantDeps, type Granter } from '../../src/authz/grants.ts'
import { retireRole } from '../../src/authz/roles.ts'
import { ALL_MODULES, buildWorld, insertCustomRole, insertOrgUnit, makeRegistry, seedGrant, type World } from './world.ts'

const NOW = () => Math.floor(Date.now() / 1000)
const reg = makeRegistry(ALL_MODULES)
const deps: GrantDeps = { enabledModules: reg.read }
const claims = (age: number) => ({ sub: 'sub-ca', acr: 'loa2', auth_time: NOW() - age })
const as = (age: number): Granter => ({ kind: 'person', claims: claims(age) })
const code = (p: Promise<unknown>) => p.then(() => 'accepted', (e: { code?: string }) => e.code ?? 'error')

let w: World
let unit: string
beforeAll(async () => {
  w = await buildWorld('roleprivileged', undefined, ['ca', 'p1'])
  unit = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'committee', 'Haushalt')
  await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.verwaltung, personId: w.persons.ca!, key: 'council_admin' })
}, 240_000)
afterAll(async () => {
  await w?.db.close()
})

const issue = (role: string, age: number) =>
  issueGrant(w.db.app, deps, w.db.customerId, as(age), { bodyId: w.bodyA, subjectPersonId: w.persons.p1!, grantKind: 'role', key: role, granterRole: 'council_admin', resource: { kind: 'org_unit', id: unit } })

describe('a customer-defined role with a privileged right among its keys and no flag on its row', () => {
  it('asks for the fresh step-up to be issued, revoked and retired; an ordinary role asks for nothing', async () => {
    await insertCustomRole(w.db.admin, w.db.customerId, 'cr_000000000001', { owner: unit, capabilityKeys: ['idt.membership.manage'], privileged: false })
    await insertCustomRole(w.db.admin, w.db.customerId, 'cr_000000000002', { owner: unit, capabilityKeys: ['gov.meeting.chair'], privileged: false })

    expect(await code(issue('cr_000000000001', 4000))).toBe('insufficient_user_authentication')
    const grant = await issue('cr_000000000001', 10)
    expect(await code(revokeGrant(w.db.app, deps, w.db.customerId, as(4000), grant.grant_id))).toBe('insufficient_user_authentication')
    expect((await revokeGrant(w.db.app, deps, w.db.customerId, as(10), grant.grant_id)).state).toBe('revoked')
    expect(await code(retireRole(w.db.app, deps, w.db.customerId, { kind: 'person', claims: claims(4000) }, 'cr_000000000001'))).toBe('insufficient_user_authentication')
    expect((await retireRole(w.db.app, deps, w.db.customerId, { kind: 'person', claims: claims(10) }, 'cr_000000000001')).state).toBe('retired')

    const plain = await issue('cr_000000000002', 4000)
    expect((await revokeGrant(w.db.app, deps, w.db.customerId, as(4000), plain.grant_id)).state).toBe('revoked')
    expect((await retireRole(w.db.app, deps, w.db.customerId, { kind: 'person', claims: claims(4000) }, 'cr_000000000002')).state).toBe('retired')
  })
})
