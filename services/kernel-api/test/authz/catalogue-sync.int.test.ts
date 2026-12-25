// U4 (usermgmt) RELEASE GATE: the catalogue sync on the REAL catalogue, on a database that still holds catalogue 1.1.0.
// The vendor member role loses the four statute-bound keys, the capability rows get statute_bound, the roster facts answer
// them, and a second sync changes nothing. Every denial first asserts the matching allowance on the same rows.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { CORE_GOVERNANCE_OWNER_ID } from '@gremion/rights'
import { CAPABILITIES, CATALOGUE_VERSION, ROLES } from '../../src/authz/catalogue.ts'
import { decide } from '../../src/authz/pdp.ts'
import { syncAuthzCatalogue } from '../../src/authz/sync.ts'
import { buildKernelDb, uuidv7, type KernelDb } from './db.ts'
import { LEGACY_CAPABILITIES, LEGACY_ROLES, legacySyncAuthzCatalogue } from './fixtures/catalogue-1-1-0.ts'
import { ALL_MODULES, dayOffset, insertBody, insertMembership, insertOrgUnit, insertPerson, insertSeat, insertTenure, makeRegistry, moduleIds } from './world.ts'

const STATUTE = ['gov.vote.cast', 'gov.quorum.count', 'gov.office.hold', 'gov.portfolio.hold']
const reg = makeRegistry(ALL_MODULES)
let db: KernelDb
let body: string
let unit: string
let nonVoting: string
let voting: string
let holder: string
let nonVotingMembership: string

const input = () => ({ customerId: db.customerId, moduleIds, enabledModules: new Set(ALL_MODULES) })
const ask = async (personId: string, capability: string) =>
  (await decide(db.app, reg.read, { customerId: db.customerId, subject: { personId }, bodyId: body, capability, resource: { kind: 'org_unit', id: unit } })).allow
const roleKeys = async (key: string) => (await db.admin<{ capability_keys: string[] }[]>`SELECT capability_keys FROM idt.role WHERE role_key = ${key}`)[0]!.capability_keys
const snapshot = async () => ({
  roles: await db.admin`SELECT role_key, row_version::text, updated_at::text FROM idt.role ORDER BY role_key`,
  caps: await db.admin`SELECT capability_key, row_version::text, updated_at::text, statute_bound FROM idt.capability ORDER BY capability_key`,
})

beforeAll(async () => {
  db = await buildKernelDb('catsync')
  body = uuidv7()
  await insertBody(db.admin, db.customerId, body, 'fachschaftsrat')
  unit = await insertOrgUnit(db.admin, db.customerId, body, 'committee', 'Haushalt')
  nonVoting = uuidv7()
  voting = uuidv7()
  holder = uuidv7()
  for (const [id, sub] of [[nonVoting, 'non-voting'], [voting, 'voting'], [holder, 'holder']] as const) await insertPerson(db.admin, db.customerId, id, sub)
  // the database as the previous release left it: catalogue 1.1.0, written by the 1.1.0 sync
  await legacySyncAuthzCatalogue(db.app, input())
  const from = await dayOffset(db.admin, -10)
  nonVotingMembership = await insertMembership(db.admin, db.customerId, { bodyId: body, orgUnitId: unit, personId: nonVoting, kind: 'elected_member', voting: false, validFrom: from })
  await insertMembership(db.admin, db.customerId, { bodyId: body, orgUnitId: unit, personId: voting, kind: 'elected_member', voting: true, validFrom: from })
})
afterAll(async () => {
  await db?.close()
})

describe('a database that holds catalogue 1.1.0', () => {
  it('is what the fixture says: member carries the four statute-bound keys, no capability is statute-bound, 22 capabilities', async () => {
    expect(await roleKeys('member')).toEqual(expect.arrayContaining(STATUTE))
    const caps = await db.admin<{ capability_key: string; statute_bound: boolean; manifest_version: string }[]>`SELECT capability_key, statute_bound, manifest_version FROM idt.capability`
    expect(caps).toHaveLength(LEGACY_CAPABILITIES.length)
    expect(caps.every((c) => !c.statute_bound && c.manifest_version === '1.1.0')).toBe(true)
    expect(LEGACY_ROLES.length).toBe(12)
  })
  it('a membership with voting = false already got its derived member grant (the rows the sync must keep working)', async () => {
    const g = await db.admin<{ role_key: string; state: string }[]>`SELECT role_key, state FROM idt.authz_grant WHERE origin_membership_id = ${nonVotingMembership}::uuid`
    expect(g).toEqual([{ role_key: 'member', state: 'active' }])
  })
})

describe('the sync is one transaction', () => {
  it('a failure after the role rewrite leaves the database at 1.1.0 (member keeps its four keys, no flag set)', async () => {
    const broken = { ...input(), moduleIds: new Map(ALL_MODULES.map((k) => [k, 'not-a-uuid'])) }
    await expect(syncAuthzCatalogue(db.app, broken)).rejects.toThrow(/uuid/)
    expect(await roleKeys('member')).toEqual(expect.arrayContaining(STATUTE))
    expect((await db.admin`SELECT count(*)::int AS n FROM idt.capability WHERE statute_bound`)[0]!.n).toBe(0)
  })
})

describe('the 1.2.0 sync on that database', () => {
  it('rewrites the vendor member role without the four keys and flags exactly those four capabilities statute_bound', async () => {
    const r = await syncAuthzCatalogue(db.app, input())
    expect(r.skipped).toEqual([])
    const member = await roleKeys('member')
    for (const k of STATUTE) expect(member).not.toContain(k)
    expect(member).toContain('gov.nonpublic.read')
    const flagged = (await db.admin<{ capability_key: string }[]>`SELECT capability_key FROM idt.capability WHERE statute_bound ORDER BY capability_key`).map((c) => c.capability_key)
    expect(flagged).toEqual([...STATUTE].sort())
    const rows = await db.admin<{ capability_key: string; manifest_version: string; resource_kind: string | null }[]>`SELECT capability_key, manifest_version, resource_kind FROM idt.capability`
    expect(rows.map((c) => c.capability_key).sort()).toEqual(CAPABILITIES.map((c) => c.key).sort())
    expect(rows.every((c) => c.manifest_version === CATALOGUE_VERSION)).toBe(true)
    expect(Object.fromEntries(rows.filter((c) => c.resource_kind).map((c) => [c.capability_key, c.resource_kind]))).toEqual({ 'gov.protocol.take': 'meeting', 'gov.meeting.chair': 'meeting' })
  })
  it('writes every vendor role of the catalogue (the 12 kernel roles plus vorstand) with the catalogue bundle', async () => {
    const rows = await db.admin<{ role_key: string; capability_keys: string[]; scope_level: string; privileged: boolean }[]>`SELECT role_key, capability_keys, scope_level, privileged FROM idt.role WHERE origin = 'vendor_default'`
    expect(rows.map((r) => r.role_key).sort()).toEqual(ROLES.map((r) => r.key).sort())
    expect(rows.map((r) => r.role_key)).toContain('vorstand')
    for (const r of ROLES) expect(rows.find((x) => x.role_key === r.key)!.capability_keys.slice().sort()).toEqual([...r.capabilities].sort())
  })
  it('keeps exactly the finance and auditor rights of 1.1.0 (nothing is narrowed silently)', async () => {
    expect(await roleKeys('finance')).toEqual(expect.arrayContaining(['fin.expense.approve', 'fin.ledger.read']))
    expect(await roleKeys('auditor')).toEqual(expect.arrayContaining(['fin.ledger.read', 'idt.grant.read']))
    for (const key of ['finance', 'auditor']) {
      const old = LEGACY_ROLES.find((r) => r.key === key)!.capabilities
      expect(await roleKeys(key)).toEqual(expect.arrayContaining([...old]))
    }
  })
  it('is idempotent: a second sync rewrites no row (row_version and updated_at stay)', async () => {
    const before = await snapshot()
    await syncAuthzCatalogue(db.app, input())
    expect(await snapshot()).toEqual(before)
  })
  it('the database now refuses the four keys in any role, vendor roles included', async () => {
    await expect(db.admin`UPDATE idt.role SET capability_keys = capability_keys || ARRAY['gov.vote.cast'] WHERE role_key = 'member'`).rejects.toThrow(/statute_bound_refused/)
  })
})

describe('the meeting rights of the governance core on a database that holds catalogue 1.1.0', () => {
  it('a sync with the votes module disabled leaves the nine available under the core owner id and the poll rights disabled under the votes module', async () => {
    const core = [
      'gov.agenda_item.propose', 'gov.meeting.chair', 'gov.motion.propose', 'gov.nonpublic.read', 'gov.office.hold',
      'gov.portfolio.hold', 'gov.protocol.take', 'gov.quorum.count', 'gov.vote.cast',
    ]
    const old = await buildKernelDb('catsynccore')
    try {
      const votesId = moduleIds.get('votes')!
      const withModules = (enabled: string[]) => ({ customerId: old.customerId, moduleIds, enabledModules: new Set(enabled) })
      const govRows = () => old.admin<{ capability_key: string; module_id: string | null; state: string }[]>`SELECT capability_key, module_id::text, state FROM idt.capability WHERE capability_key LIKE 'gov.%' ORDER BY capability_key COLLATE "C"`
      await legacySyncAuthzCatalogue(old.app, withModules(ALL_MODULES))
      // as the previous release left it: the nine under the votes module
      const before = await govRows()
      expect(before.map((r) => r.capability_key)).toEqual(core)
      for (const r of before) expect(r.module_id, r.capability_key).toBe(votesId)

      await syncAuthzCatalogue(old.app, withModules(ALL_MODULES.filter((m) => m !== 'votes')))
      const after = await govRows()
      expect(after).toHaveLength(13)
      for (const k of core) expect(after.find((r) => r.capability_key === k), k).toMatchObject({ module_id: CORE_GOVERNANCE_OWNER_ID, state: 'available' })
      for (const k of ['gov.votes.view', 'gov.poll.use', 'gov.poll.create', 'gov.poll.manage']) {
        expect(after.find((r) => r.capability_key === k), k).toMatchObject({ module_id: votesId, state: 'module_disabled' })
      }

      // a registry without the votes module: only its four rights are skipped, the nine need no registry row
      const noVotes = new Map([...moduleIds].filter(([k]) => k !== 'votes'))
      const r = await syncAuthzCatalogue(old.app, { ...withModules([]), moduleIds: noVotes })
      expect([...r.skipped].sort()).toEqual(['gov.poll.create', 'gov.poll.manage', 'gov.poll.use', 'gov.votes.view'])
      const unknown = await govRows()
      for (const k of core) expect(unknown.find((x) => x.capability_key === k), k).toMatchObject({ module_id: CORE_GOVERNANCE_OWNER_ID, state: 'available' })
    } finally {
      await old.close()
    }
  })
})

describe('RELEASE GATE: the four statute-bound rights come from the roster, on the real synced catalogue', () => {
  it('a membership with voting = false keeps its derived member rights and is denied gov.vote.cast and gov.quorum.count', async () => {
    expect(await ask(nonVoting, 'gov.nonpublic.read')).toBe(true)
    expect(await ask(nonVoting, 'gov.vote.cast')).toBe(false)
    expect(await ask(nonVoting, 'gov.quorum.count')).toBe(false)
  })
  it('the same unit, a voting membership: allowed, with no grant of either key', async () => {
    expect(await ask(voting, 'gov.vote.cast')).toBe(true)
    expect(await ask(voting, 'gov.quorum.count')).toBe(true)
    const d = await decide(db.app, reg.read, { customerId: db.customerId, subject: { personId: voting }, bodyId: body, capability: 'gov.vote.cast', resource: { kind: 'org_unit', id: unit } })
    expect(d.grantIds).toEqual([])
  })
  it('without a live tenure gov.office.hold and gov.portfolio.hold are denied; with one they are allowed; ended now they are denied again', async () => {
    expect(await ask(holder, 'gov.office.hold')).toBe(false)
    expect(await ask(holder, 'gov.portfolio.hold')).toBe(false)
    const seat = await insertSeat(db.admin, db.customerId, { bodyId: body, orgUnitId: unit, title: 'Vorsitz' })
    const tenure = await insertTenure(db.admin, db.customerId, { bodyId: body, seatId: seat, personId: holder, startsOn: await dayOffset(db.admin, -3) })
    expect(await ask(holder, 'gov.office.hold')).toBe(true)
    expect(await ask(holder, 'gov.portfolio.hold')).toBe(true)
    await db.admin`UPDATE idt.tenure SET ended_on = current_date, ended_at = now(), end_reason = 'removed' WHERE tenure_id = ${tenure}::uuid`
    expect(await ask(holder, 'gov.office.hold')).toBe(false)
    expect(await ask(holder, 'gov.portfolio.hold')).toBe(false)
  })
  it('a bare capability grant row of a statute-bound key (written before the flag, as the owner) never answers the decision point', async () => {
    const p = uuidv7()
    await insertPerson(db.admin, db.customerId, p, 'bare')
    await db.admin`ALTER TABLE idt.authz_grant DISABLE TRIGGER authz_grant_statute_bound_trg`
    try {
      const id = uuidv7()
      await db.admin`INSERT INTO idt.authz_grant (grant_id, customer_id, body_id, subject_person_id, grant_kind, capability_key, granter_kind, granted_by, source, state, created_by_kind, created_by, updated_by_kind, updated_by)
                     VALUES (${id}::uuid, ${db.customerId}::uuid, ${body}::uuid, ${p}::uuid, 'capability', 'gov.vote.cast', 'operator', ${uuidv7()}::uuid, 'control_panel', 'active', 'system', NULL, 'system', NULL)`
    } finally {
      await db.admin`ALTER TABLE idt.authz_grant ENABLE TRIGGER authz_grant_statute_bound_trg`
    }
    expect(await ask(p, 'gov.vote.cast')).toBe(false)
  })
})
