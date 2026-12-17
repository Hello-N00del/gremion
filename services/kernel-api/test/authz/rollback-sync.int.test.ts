// U4 (usermgmt) rollback proof, addition 6: once statute_bound is set a rollback to the previous image cannot re-sync catalogue 1.1.0.
// The previous image's sync (a frozen copy, test/authz/fixtures/catalogue-1-1-0.ts, stands in for it: this file replaces
// src/authz/sync.ts by it for every importer, the CLI, the boot sync and the after-migrate hook, which are unchanged by U4)
// writes the old vendor member role with the four statute-bound keys; the database refuses it. What follows is what the old
// server does at start, shown by running its own entry points against a database on catalogue 1.2.0.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { TenantRow } from '../../src/app/deps.ts'
import { buildKernelDb, uuidv7, type KernelDb } from './db.ts'
import { legacySyncAuthzCatalogue } from './fixtures/catalogue-1-1-0.ts'
import { ALL_MODULES, dayOffset, insertBody, insertMembership, insertOrgUnit, insertPerson, makeRegistry, moduleIds } from './world.ts'

vi.mock('../../src/authz/sync.ts', async () => {
  const legacy = await import('./fixtures/catalogue-1-1-0.ts')
  return { syncAuthzCatalogue: legacy.legacySyncAuthzCatalogue }
})

const { bootSync, syncAfterMigrate } = await import('../../src/authz/after-migrate.ts')
const { runAuthzCli } = await import('../../src/authz/cli.ts')
type Deps = Parameters<typeof runAuthzCli>[2]

const STATUTE = ['gov.vote.cast', 'gov.quorum.count', 'gov.office.hold', 'gov.portfolio.hold']
let db: KernelDb
let votingMember: string
let unit: string
let body: string

const deps = (): Deps => ({
  listCustomerIds: async () => [db.customerId],
  lookup: async (id) => ({ customerId: id, slug: 's', status: 'active', realm: 'r', issuer: 'i', kcInternal: 'k', dbConnRef: 'x' }) as TenantRow,
  db: async () => db.app,
  moduleIds: async () => moduleIds,
  enabledModules: makeRegistry(ALL_MODULES).read,
})
const memberKeys = async () => (await db.admin<{ capability_keys: string[] }[]>`SELECT capability_keys FROM idt.role WHERE role_key = 'member'`)[0]!.capability_keys

beforeAll(async () => {
  db = await buildKernelDb('rollback')
  // the database as release 1.2.0 leaves it: written by the real sync, not by the mocked one
  const { syncAuthzCatalogue } = await vi.importActual<typeof import('../../src/authz/sync.ts')>('../../src/authz/sync.ts')
  await syncAuthzCatalogue(db.app, { customerId: db.customerId, moduleIds, enabledModules: new Set(ALL_MODULES) })
  body = uuidv7()
  await insertBody(db.admin, db.customerId, body, 'fachschaftsrat')
  unit = await insertOrgUnit(db.admin, db.customerId, body, 'committee', 'Haushalt')
  votingMember = uuidv7()
  await insertPerson(db.admin, db.customerId, votingMember, 'voter')
  await insertMembership(db.admin, db.customerId, { bodyId: body, orgUnitId: unit, personId: votingMember, kind: 'elected_member', voting: true, validFrom: await dayOffset(db.admin, -5) })
})
afterAll(async () => {
  await db?.close()
})

describe('the previous image against a database on catalogue 1.2.0', () => {
  it('its sync raises statute_bound_refused and writes nothing (member stays without the four keys, the flag stays, vorstand stays)', async () => {
    const before = await memberKeys()
    for (const k of STATUTE) expect(before).not.toContain(k)
    await expect(legacySyncAuthzCatalogue(db.app, { customerId: db.customerId, moduleIds, enabledModules: new Set(ALL_MODULES) })).rejects.toThrow(/statute_bound_refused/)
    expect(await memberKeys()).toEqual(before)
    expect((await db.admin`SELECT count(*)::int AS n FROM idt.capability WHERE statute_bound`)[0]!.n).toBe(4)
    expect((await db.admin`SELECT count(*)::int AS n FROM idt.role WHERE role_key = 'vorstand'`)[0]!.n).toBe(1)
  })

  it('its boot sync (kernel-api serve) names the failure in the log and the server still starts: bootSync never throws', async () => {
    const warnings: string[] = []
    await expect(bootSync(deps(), (msg, fields) => warnings.push(`${msg} ${JSON.stringify(fields ?? {})}`))).resolves.toBeUndefined()
    expect(warnings.some((w) => w.includes('AUTHZ-FAILED') && w.includes('statute_bound_refused'))).toBe(true)
    expect(warnings.some((w) => w.includes('at least one customer failed'))).toBe(true)
  })

  it('its migrate one-shot (kernel-api migrate, which syncs after a successful migrate) exits 1 with the same named line: a rollback deploy that waits for that exit code fails', async () => {
    const err: string[] = []
    const code = await syncAfterMigrate(['migrate'], 0, { out: () => undefined, err: (l) => err.push(l) }, () => deps())
    expect(code).toBe(1)
    expect(err.some((l) => l.startsWith('AUTHZ-FAILED') && l.includes('statute_bound_refused'))).toBe(true)
  })

  it('what the previous decision point answers meanwhile: nobody votes (its grants-only rule finds no gov.vote.cast in any role), a voting member included', async () => {
    // the previous image's decision query, verbatim in substance: a role grant answers a capability only through the role's capability_keys
    const old = await db.admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM idt.authz_grant g JOIN idt.role r ON r.role_key = g.role_key AND r.state = 'active'
       WHERE g.subject_person_id = ${votingMember}::uuid AND g.state IN ('active', 'scheduled') AND 'gov.vote.cast' = ANY (r.capability_keys)`
    // the control: the member grant of this person exists and is live, it just does not carry the key any more
    const held = await db.admin<{ n: number }[]>`SELECT count(*)::int AS n FROM idt.authz_grant WHERE subject_person_id = ${votingMember}::uuid AND role_key = 'member' AND state = 'active'`
    expect(held[0]!.n).toBe(1)
    expect(old[0]!.n).toBe(0)
  })
})
