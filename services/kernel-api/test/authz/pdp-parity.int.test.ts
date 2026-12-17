// U4 (usermgmt, Review Focus 2) PDP parity: the kernel decision point and @gremion/rights' evaluate() answer every check of the shared
// fixtures the same way. The fixtures (packages/rights/test/fixtures/parity-cases.json and parity-cases-pdp.json) are replayed through
// the decision point on real rows: bodies, committees, roles, grants, memberships and tenures are written to a kernel database and
// decideScoped() is asked. evaluate() is run over Facts read back from the SAME rows (roles, grants and roster facts from the database,
// never from the fixture's own role table), and the hand-written expectation of the fixture is the third voice: any two that differ fail.
// EVERY check is replayed: the `pdp: false` flag of the base fixture ("not replayable against the decision point") and its pdpNote
// are the history of the old body-only decision point, they are not consulted here.
//
// Mapping: scope { unit } = the committee (decideScoped reads its body); scope 'customer' = the customer as a whole (no body, no resource).
// The body form (decide) is replayed too, for the checks the base fixture marks pdp: true: unit = the committee's body plus resource kind
// org_unit and the committee id; customer = any body of the customer with no resource. It is the isolation form and agrees there.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { evaluate, type Facts, type GrantFact, type RightKey, type RoleFact } from '@gremion/rights'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { decide, decideScoped } from '../../src/authz/pdp.ts'
import { buildKernelDb, uuidv7, type KernelDb } from './db.ts'
import { syncAuthzCatalogue } from '../../src/authz/sync.ts'
import { ALL_MODULES, dayOffset, insertBody, insertCustomRole, insertMembership, insertOrgUnit, insertPerson, insertSeat, insertTenure, makeRegistry, moduleIds, seedGrant } from './world.ts'

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', 'packages', 'rights', 'test', 'fixtures')

interface FixtureGrant { kind: 'role' | 'capability'; role?: string; capability?: string; body: string; resource: string | null; validFrom?: string; validUntil?: string; state?: string }
interface FixtureCheck { right: RightKey; scope: string; expect: boolean; pdp: boolean; pdpNote?: string }
interface FixtureCase {
  name: string
  grants: FixtureGrant[]
  checks: FixtureCheck[]
  disabledModules?: string[]
  votingUnits?: string[]
  officeUnits?: string[]
  accountActive?: boolean
  roleStates?: Record<string, 'active' | 'retired'>
}
interface Base {
  now: string
  verwaltungBodyId: string
  bodies: Record<string, string>
  units: Record<string, { id: string; body: string }>
  customRoles: Record<string, { capabilityKeys: string[]; scopeLevel: 'body' | 'customer'; state: 'active' | 'retired' }>
  cases: FixtureCase[]
}
const base = JSON.parse(readFileSync(join(FIXTURES, 'parity-cases.json'), 'utf8')) as Base
const extra = JSON.parse(readFileSync(join(FIXTURES, 'parity-cases-pdp.json'), 'utf8')) as { cases: FixtureCase[] }
const CASES: Array<{ file: string; c: FixtureCase }> = [...base.cases.map((c) => ({ file: 'base', c })), ...extra.cases.map((c) => ({ file: 'extra', c }))]

let db: KernelDb
let people = 0
const bodyId = (k: string): string => (k === 'verwaltung' ? base.verwaltungBodyId : base.bodies[k]!)
const unitId = (k: string): string => base.units[k]!.id
const reg = (disabled: string[] = []) => makeRegistry(ALL_MODULES.filter((m) => !disabled.includes(m)))

/** The fixture's absolute instants, read relative to the fixture clock: before it = well in the past, after it = well in the future (the database clock is the real one). */
const HOUR = 3_600_000
function instant(fixtureTime: string | undefined, fallback: 'past'): string
function instant(fixtureTime: string | undefined, fallback: null): string | null
function instant(fixtureTime: string | undefined, fallback: 'past' | null): string | null {
  if (fixtureTime === undefined) return fallback === 'past' ? new Date(Date.now() - 48 * HOUR).toISOString() : null
  return new Date(Date.now() + (Date.parse(fixtureTime) >= Date.parse(base.now) ? 2 * HOUR : -2 * HOUR)).toISOString()
}

beforeAll(async () => {
  db = await buildKernelDb('parity')
  await syncAuthzCatalogue(db.app, { customerId: db.customerId, moduleIds, enabledModules: new Set(ALL_MODULES) })
  // the bodies and committees of the fixture, at the fixture's own ids
  for (const [k, id] of Object.entries(base.bodies)) await insertBody(db.admin, db.customerId, id, k === 'b1' || k === 'b2' ? 'fachschaftsrat' : 'fachschaftsrat')
  await insertBody(db.admin, db.customerId, base.verwaltungBodyId, 'verwaltung')
  for (const [k, u] of Object.entries(base.units)) await insertOrgUnit(db.admin, db.customerId, bodyId(u.body), k === 'G' ? 'group' : 'committee', `unit ${k}`, { id: u.id })
  for (const [key, r] of Object.entries(base.customRoles)) await insertCustomRole(db.admin, db.customerId, key, { capabilityKeys: r.capabilityKeys, scopeLevel: r.scopeLevel, state: r.state })
})
afterAll(async () => {
  await db?.close()
})

interface Seeded {
  person: string
  facts: Facts
}

/** Writes one case's rows for a fresh person and reads the facts back from the database. */
async function seedCase(c: FixtureCase): Promise<Seeded> {
  const person = uuidv7()
  people += 1
  await insertPerson(db.admin, db.customerId, person, `parity-${people}`)
  for (const g of c.grants) {
    const id = await seedGrant(db.admin, db.customerId, {
      bodyId: bodyId(g.body), personId: person, kind: g.kind, key: (g.kind === 'role' ? g.role : g.capability)!,
      ...(g.resource === null ? {} : { resource: { kind: 'org_unit', id: unitId(g.resource) } }),
      validFrom: instant(g.validFrom, 'past'), validUntil: instant(g.validUntil, null),
      state: Date.parse(g.validFrom ?? base.now) > Date.parse(base.now) ? 'scheduled' : 'active',
    })
    if (g.state === 'revoked') await db.admin`UPDATE idt.authz_grant SET state = 'revoked', revoked_at = now(), revoke_reason = 'manual', revoked_by_kind = 'system' WHERE grant_id = ${id}::uuid`
  }
  // the roster facts: a live voting membership, a live tenure; their derived grants are closed so that only the fixture's grants remain
  const from = await dayOffset(db.admin, -30)
  for (const u of c.votingUnits ?? []) {
    const m = await insertMembership(db.admin, db.customerId, { bodyId: bodyId(base.units[u]!.body), orgUnitId: unitId(u), personId: person, kind: 'elected_member', voting: true, validFrom: from })
    await db.admin`UPDATE idt.authz_grant SET state = 'revoked', revoked_at = now(), revoke_reason = 'origin_ended', revoked_by_kind = 'system' WHERE origin_membership_id = ${m}::uuid`
  }
  for (const u of c.officeUnits ?? []) {
    const seat = await insertSeat(db.admin, db.customerId, { bodyId: bodyId(base.units[u]!.body), orgUnitId: unitId(u), title: `Amt ${u}` })
    await insertTenure(db.admin, db.customerId, { bodyId: bodyId(base.units[u]!.body), seatId: seat, personId: person, startsOn: from })
  }
  if (c.accountActive === false) await db.admin`UPDATE idt.person SET account_state = 'disabled', disabled_at = now() WHERE person_id = ${person}::uuid`
  return { person, facts: await readFacts(person, c) }
}

/** Facts for evaluate(), from the rows: roles, grants, units and the roster facts, not from the fixture's role table. */
async function readFacts(person: string, c: FixtureCase): Promise<Facts> {
  const roles = new Map<string, RoleFact>()
  for (const r of await db.admin<{ role_key: string; capability_keys: string[]; scope_level: 'body' | 'customer'; state: 'active' | 'retired' }[]>`SELECT role_key, capability_keys, scope_level, state FROM idt.role`) {
    roles.set(r.role_key, { capabilityKeys: r.capability_keys, scopeLevel: r.scope_level, state: r.state })
  }
  const grants: GrantFact[] = (await db.admin<{ body_id: string; grant_kind: 'role' | 'capability'; role_key: string | null; capability_key: string | null; resource_id: string | null; valid_from: Date; valid_until: Date | null; state: string }[]>`
    SELECT body_id::text, grant_kind, role_key, capability_key, resource_id::text, valid_from, valid_until, state FROM idt.authz_grant WHERE subject_person_id = ${person}::uuid`).map((g) => {
    const common = { bodyId: g.body_id, resourceId: g.resource_id, validFrom: g.valid_from, validUntil: g.valid_until, state: g.state }
    return g.grant_kind === 'role' ? { kind: 'role' as const, roleKey: g.role_key!, ...common } : { kind: 'capability' as const, capabilityKey: g.capability_key!, ...common }
  })
  const units = await db.admin<{ org_unit_id: string; body_id: string }[]>`SELECT org_unit_id::text, body_id::text FROM idt.org_unit`
  const active = (await db.admin<{ account_state: string }[]>`SELECT account_state FROM idt.person WHERE person_id = ${person}::uuid`)[0]!.account_state === 'active'
  const voting = await db.admin<{ org_unit_id: string }[]>`SELECT org_unit_id::text FROM idt.membership WHERE person_id = ${person}::uuid AND voting AND idt.is_live(valid_from, valid_until, ended_at)`
  const office = await db.admin<{ org_unit_id: string }[]>`SELECT s.org_unit_id::text FROM idt.tenure t JOIN idt.seat s ON s.seat_id = t.seat_id WHERE t.person_id = ${person}::uuid AND idt.is_live(t.starts_on, t.ended_on, t.ended_at)`
  const catalogueModules = ['board', 'calendar', 'votes', 'elections', 'content', 'files', 'messaging', 'publishing', 'handover', 'vault', 'finance']
  return {
    grants, roles, unitBody: new Map(units.map((u) => [u.org_unit_id, u.body_id])), verwaltungBodyId: base.verwaltungBodyId,
    now: (await db.admin<{ now: Date }[]>`SELECT now() AS now`)[0]!.now,
    // the complement of the registry's enabled set (every catalogue module that is not enabled)
    disabledModules: new Set(catalogueModules.filter((m) => !ALL_MODULES.filter((x) => !(c.disabledModules ?? []).includes(x)).includes(m))),
    votingUnits: new Set(voting.map((v) => v.org_unit_id)), officeUnits: new Set(office.map((o) => o.org_unit_id)), accountActive: active,
  }
}

const scopeOf = (k: string) => (k === 'customer' ? ('customer' as const) : { unit: unitId(k) })

describe('the decision point answers every fixture check as evaluate() and the expectation do', () => {
  it('replays a meaningful number of cases and checks, every check of both files, none skipped', () => {
    const checks = CASES.flatMap(({ c }) => c.checks)
    expect(CASES.length).toBeGreaterThanOrEqual(30)
    expect(checks.length).toBeGreaterThanOrEqual(125)
    expect(checks.some((k) => !k.pdp)).toBe(true) // the pdp:false ones are replayed too
  })

  for (const { file, c } of CASES) {
    it(`${file}: ${c.name}`, async () => {
      // a retired vendor role is global state: set for this case, restored after it (the cases run one after the other)
      const states = Object.entries(c.roleStates ?? {})
      for (const [role, state] of states) await db.admin`UPDATE idt.role SET state = ${state} WHERE role_key = ${role}`
      try {
        const s = await seedCase(c)
        const registry = reg(c.disabledModules)
        const wrong: string[] = []
        for (const k of c.checks) {
          const scope = scopeOf(k.scope)
          const d = await decideScoped(db.app, registry.read, { customerId: db.customerId, subject: { personId: s.person }, capability: k.right, scope })
          const e = evaluate(s.facts, k.right, scope)
          if (d.allow !== k.expect || e !== k.expect) wrong.push(`${k.right} @ ${k.scope}: expect ${k.expect}, decision point ${d.allow} (${d.reason}), evaluate ${e}`)
        }
        expect(wrong).toEqual([])
      } finally {
        for (const [role] of states) await db.admin`UPDATE idt.role SET state = 'active' WHERE role_key = ${role}`
      }
    })
  }
})

describe('the body form (decide) agrees with the fixtures where the base fixture marks the check replayable (pdp: true)', () => {
  for (const { file, c } of CASES.filter((x) => x.file === 'base')) {
    const replayable = c.checks.filter((k) => k.pdp)
    if (replayable.length === 0) continue
    it(`${file}: ${c.name}`, async () => {
      const states = Object.entries(c.roleStates ?? {})
      for (const [role, state] of states) await db.admin`UPDATE idt.role SET state = ${state} WHERE role_key = ${role}`
      try {
        const s = await seedCase(c)
        const registry = reg(c.disabledModules)
        const allBodies = [...Object.values(base.bodies), base.verwaltungBodyId]
        const wrong: string[] = []
        for (const k of replayable) {
          const ask = async (body: string, resource?: { kind: string; id: string }) =>
            (await decide(db.app, registry.read, { customerId: db.customerId, subject: { personId: s.person }, bodyId: body, capability: k.right, ...(resource ? { resource } : {}) })).allow
          let got: boolean
          if (k.scope === 'customer') {
            got = false
            for (const b of allBodies) got ||= await ask(b)
          } else {
            const u = base.units[k.scope]!
            got = await ask(bodyId(u.body), { kind: 'org_unit', id: u.id })
          }
          if (got !== k.expect) wrong.push(`${k.right} @ ${k.scope}: expect ${k.expect}, body form ${got}`)
        }
        expect(wrong).toEqual([])
      } finally {
        for (const [role] of states) await db.admin`UPDATE idt.role SET state = 'active' WHERE role_key = ${role}`
      }
    })
  }
})

describe('the pinned quadrant the fixtures never ask: a standing grant of a body asked in the body form with no resource', () => {
  it('a body admin without a resource is allowed in its own body (the write authorizer and the grant service ask exactly this), denied in another body', async () => {
    const p = uuidv7()
    await insertPerson(db.admin, db.customerId, p, 'standing')
    await seedGrant(db.admin, db.customerId, { bodyId: bodyId('b1'), personId: p, key: 'body_admin' })
    const at = async (b: string, cap: string) => (await decide(db.app, reg().read, { customerId: db.customerId, subject: { personId: p }, bodyId: b, capability: cap })).allow
    expect(await at(bodyId('b1'), 'idt.membership.manage')).toBe(true)
    expect(await at(bodyId('b1'), 'idt.grant.manage')).toBe(true)
    expect(await at(bodyId('b2'), 'idt.membership.manage')).toBe(false)
    // a grant restricted to one committee is no standing grant: the body form without a resource finds nothing
    const q = uuidv7()
    await insertPerson(db.admin, db.customerId, q, 'restricted')
    await seedGrant(db.admin, db.customerId, { bodyId: bodyId('b1'), personId: q, key: 'body_admin', resource: { kind: 'org_unit', id: unitId('A') } })
    const ask = async (resource?: { kind: string; id: string }) => (await decide(db.app, reg().read, { customerId: db.customerId, subject: { personId: q }, bodyId: bodyId('b1'), capability: 'idt.membership.manage', ...(resource ? { resource } : {}) })).allow
    expect(await ask({ kind: 'org_unit', id: unitId('A') })).toBe(true)
    expect(await ask({ kind: 'org_unit', id: unitId('B') })).toBe(false)
    expect(await ask()).toBe(false)
  })
})

// The body form is the isolation form (TASK-115): it is pinned by the body isolation matrix and is NOT the rule of evaluate(). It differs
// in exactly these four ways, each pinned here so a change of either side is a visible decision, not drift. The product callers that
// need the evaluate() answer (the app's can(), U8's roster routes) ask the scope form.
describe('where the body form differs from evaluate() and the scope form, pinned', () => {
  const both = async (p: string, capability: string, body: string, scope: { unit: string } | 'customer', resource?: { kind: string; id: string }) => ({
    bodyForm: (await decide(db.app, reg().read, { customerId: db.customerId, subject: { personId: p }, bodyId: body, capability, ...(resource ? { resource } : {}) })).allow,
    scopeForm: (await decideScoped(db.app, reg().read, { customerId: db.customerId, subject: { personId: p }, capability, scope })).allow,
  })
  it('1. a level-a right held at another unit: the scope form holds it everywhere, the body form only where the grant sits', async () => {
    const p = uuidv7()
    await insertPerson(db.admin, db.customerId, p, 'diff-a')
    await seedGrant(db.admin, db.customerId, { bodyId: bodyId('b1'), personId: p, key: 'member', resource: { kind: 'org_unit', id: unitId('A') } })
    expect(await both(p, 'files.use', bodyId('b2'), { unit: unitId('G') }, { kind: 'org_unit', id: unitId('G') })).toEqual({ bodyForm: false, scopeForm: true })
    expect(await both(p, 'files.use', bodyId('b1'), { unit: unitId('A') }, { kind: 'org_unit', id: unitId('A') })).toEqual({ bodyForm: true, scopeForm: true })
  })
  it('2. a customer-wide role asked in an ordinary body: the scope form reaches it, the body form counts a customer-level role in the administration body only', async () => {
    const p = uuidv7()
    await insertPerson(db.admin, db.customerId, p, 'diff-b')
    await seedGrant(db.admin, db.customerId, { bodyId: base.verwaltungBodyId, personId: p, key: 'council_admin' })
    expect(await both(p, 'idt.membership.manage', bodyId('b2'), { unit: unitId('G') }, { kind: 'org_unit', id: unitId('G') })).toEqual({ bodyForm: false, scopeForm: true })
    expect((await both(p, 'idt.membership.manage', base.verwaltungBodyId, { unit: unitId('V') }, { kind: 'org_unit', id: unitId('V') })).bodyForm).toBe(true)
  })
  it('3. a bare capability grant of a customer-level (level c) right in the administration body: the body form allows it (the permissive direction), the scope form and evaluate() do not', async () => {
    const p = uuidv7()
    await insertPerson(db.admin, db.customerId, p, 'diff-c')
    await seedGrant(db.admin, db.customerId, { bodyId: base.verwaltungBodyId, personId: p, key: 'idt.person.manage', kind: 'capability' })
    expect(await both(p, 'idt.person.manage', base.verwaltungBodyId, 'customer')).toEqual({ bodyForm: true, scopeForm: false })
  })
  it('4. a statute-bound right in the body form is a fact of ONE committee of the asked body: another body, no committee and a non-committee resource are all denied', async () => {
    const voter = uuidv7()
    await insertPerson(db.admin, db.customerId, voter, 'diff-d-vote')
    const from = await dayOffset(db.admin, -30)
    await insertMembership(db.admin, db.customerId, { bodyId: bodyId('b1'), orgUnitId: unitId('A'), personId: voter, kind: 'elected_member', voting: true, validFrom: from })
    const holder = uuidv7()
    await insertPerson(db.admin, db.customerId, holder, 'diff-d-office')
    const seat = await insertSeat(db.admin, db.customerId, { bodyId: bodyId('b1'), orgUnitId: unitId('A'), title: 'Amt body-form' })
    await insertTenure(db.admin, db.customerId, { bodyId: bodyId('b1'), seatId: seat, personId: holder, startsOn: from })
    const ask = async (p: string, capability: string, body: string, resource?: { kind: string; id: string }) =>
      (await decide(db.app, reg().read, { customerId: db.customerId, subject: { personId: p }, bodyId: body, capability, ...(resource ? { resource } : {}) })).allow
    const unitA = { kind: 'org_unit', id: unitId('A') }
    for (const [p, capabilities] of [[voter, ['gov.vote.cast', 'gov.quorum.count']], [holder, ['gov.office.hold', 'gov.portfolio.hold']]] as const) {
      for (const capability of capabilities) {
        const label = `${capability} of ${p === voter ? 'a voter' : 'an office holder'}`
        // the control: the committee of the asked body
        expect(await ask(p, capability, bodyId('b1'), unitA), `${label}: committee of the asked body`).toBe(true)
        // the committee belongs to another body than the one asked
        expect(await ask(p, capability, bodyId('b2'), unitA), `${label}: committee of another body`).toBe(false)
        // no committee is named, or the resource is not a committee
        expect(await ask(p, capability, bodyId('b1')), `${label}: no resource`).toBe(false)
        expect(await ask(p, capability, bodyId('b1'), { kind: 'meeting', id: uuidv7() }), `${label}: a meeting`).toBe(false)
      }
    }
  })
})
