import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { FLOOR_RIGHTS, RIGHTS, rightDef, type RightKey } from '../src/catalogue.ts'
import { bundleForMembership, type MembershipType, type UnitKind } from '../src/bundles.ts'
import { evaluate, evaluateAnywhere, vendorRoleFacts, type Facts, type GrantFact } from '../src/evaluate.ts'

const NOW = new Date('2026-12-14T10:00:00Z')
const A = '00000000-0000-7000-8000-00000000000a'
const B = '00000000-0000-7000-8000-00000000000b'
const BODY_1 = '00000000-0000-7000-8000-0000000000b1'
const BODY_2 = '00000000-0000-7000-8000-0000000000b2'
const VERW = '00000000-0000-7000-8000-0000000000e0'

const base = (over: Partial<Facts> = {}): Facts => ({
  grants: [],
  unitBody: new Map([[A, BODY_1], [B, BODY_1]]),
  verwaltungBodyId: VERW,
  roles: vendorRoleFacts(),
  now: NOW,
  disabledModules: new Set(),
  votingUnits: new Set(),
  officeUnits: new Set(),
  accountActive: true,
  ...over,
})
const role = (roleKey: string, bodyId: string, resourceId: string | null, over: Partial<GrantFact> = {}): GrantFact =>
  ({ kind: 'role', roleKey, bodyId, resourceId, validFrom: new Date('2026-01-01T00:00:00Z'), validUntil: null, state: 'active', ...over }) as GrantFact
const U = (unit: string) => ({ unit })

describe('evaluate', () => {
  it('no grants: only the floor', () => {
    const f = base()
    expect(evaluate(f, 'idt.public.read', 'customer')).toBe(true)
    expect(evaluate(f, 'cal.event.view', U(A))).toBe(true)
    const nonFloor = RIGHTS.filter((r) => r.key !== 'idt.public.read' && r.key !== 'cal.event.view')
    for (const r of nonFloor) expect(evaluate(f, r.key, U(A)), r.key).toBe(false)
  })

  it('a member grant on unit A answers level a for A and customer, and nothing unit-managing', () => {
    const f = base({ grants: [role('member', BODY_1, A)] })
    expect(evaluate(f, 'files.use', U(A))).toBe(true)
    expect(evaluate(f, 'files.use', 'customer')).toBe(true)
    expect(evaluate(f, 'idt.membership.manage', U(A))).toBe(false)
  })

  it('a unit-scoped body_admin on A does not reach child or sibling unit B nor customer rights', () => {
    const f = base({ grants: [role('body_admin', BODY_1, A)] })
    expect(evaluate(f, 'idt.membership.manage', U(A))).toBe(true)
    expect(evaluate(f, 'idt.membership.manage', U(B))).toBe(false)
    expect(evaluate(f, 'idt.membership.manage', 'customer')).toBe(false)
    expect(evaluate(f, 'idt.settings.manage', 'customer')).toBe(false)
    expect(evaluate(f, 'idt.settings.manage', U(A))).toBe(false)
  })

  it('a body-level grant (no resource) covers every unit of that body only', () => {
    const f = base({ grants: [role('body_admin', BODY_1, null)], unitBody: new Map([[A, BODY_1], [B, BODY_2]]) })
    expect(evaluate(f, 'idt.membership.manage', U(A))).toBe(true)
    expect(evaluate(f, 'idt.membership.manage', U(B))).toBe(false)
  })

  it('an unknown unit never matches a unit-level right', () => {
    const f = base({ grants: [role('body_admin', BODY_1, null)] })
    expect(evaluate(f, 'idt.membership.manage', U('00000000-0000-7000-8000-0000000000ff'))).toBe(false)
  })

  it('council_admin counts only in the verwaltung', () => {
    const inVerw = base({ grants: [role('council_admin', VERW, null)] })
    expect(evaluate(inVerw, 'idt.settings.manage', 'customer')).toBe(false) // council admin has no settings right
    expect(evaluate(inVerw, 'idt.portal.manage', 'customer')).toBe(true)
    expect(evaluate(inVerw, 'idt.membership.manage', U(B))).toBe(true)
    expect(evaluate(inVerw, 'idt.membership.manage', 'customer')).toBe(true)
    const outside = base({ grants: [role('council_admin', BODY_1, null)] })
    expect(evaluate(outside, 'idt.portal.manage', 'customer')).toBe(false)
    expect(evaluate(outside, 'idt.membership.manage', U(A))).toBe(false)
    expect(evaluate(outside, 'idt.members.view', 'customer')).toBe(false)
  })

  it('level c needs a customer-scoped role, a body-scoped role never counts', () => {
    const f = base({ grants: [role('body_admin', BODY_1, null)] })
    expect(evaluate(f, 'idt.person.manage', 'customer')).toBe(false)
    const f2 = base({ grants: [role('it_admin', VERW, null)] })
    expect(evaluate(f2, 'idt.settings.manage', 'customer')).toBe(true)
  })

  it('a customer-scoped role restricted to one resource is not customer-wide authority (kernel parity)', () => {
    const V = '00000000-0000-7000-8000-0000000000d1'
    const unitBody = new Map([[A, BODY_1], [B, BODY_1], [V, VERW]])
    for (const key of ['council_admin', 'it_admin']) {
      const f = base({ unitBody, grants: [role(key, VERW, A)] })
      // restricted to A (a unit of another body): no customer-level answer, no other unit, not even A (the grant body is not A's body)
      expect(evaluate(f, 'idt.membership.manage', U(B)), key).toBe(false)
      expect(evaluate(f, 'idt.grant.manage', 'customer'), key).toBe(false)
      expect(evaluate(f, 'idt.person.manage', 'customer'), key).toBe(false)
      expect(evaluate(f, 'idt.membership.manage', 'customer'), key).toBe(false)
    }
    const it = base({ unitBody, grants: [role('it_admin', VERW, A)] })
    expect(evaluate(it, 'idt.settings.manage', 'customer')).toBe(false)
    expect(evaluate(it, 'idt.erasure.manage', 'customer')).toBe(false)
    // restricted to a unit of the administration body: that unit only, and never a level c right
    const v = base({ unitBody, grants: [role('council_admin', VERW, V)] })
    expect(evaluate(v, 'idt.membership.manage', U(V))).toBe(true)
    expect(evaluate(v, 'idt.membership.manage', U(A))).toBe(false)
    expect(evaluate(v, 'idt.membership.manage', 'customer')).toBe(false)
    expect(evaluate(v, 'idt.person.manage', U(V))).toBe(false)
    expect(evaluate(v, 'idt.person.manage', 'customer')).toBe(false)
    // a restricted customer role held outside the administration body still counts nothing
    const out = base({ unitBody, grants: [role('council_admin', BODY_1, A)] })
    expect(evaluate(out, 'idt.membership.manage', U(A))).toBe(false)
  })

  // a date that did not parse (an Invalid Date compares false with everything) must never read as "inside the window"
  it('an invalid validFrom or validUntil date, or an invalid clock, denies', () => {
    const bad = new Date('not a date')
    const noStart = base({ grants: [role('member', BODY_1, A, { validFrom: bad })] })
    expect(evaluate(noStart, 'files.use', U(A))).toBe(false)
    expect(evaluate(noStart, 'files.use', 'customer')).toBe(false)
    const noEnd = base({ grants: [role('member', BODY_1, A, { validUntil: bad })] })
    expect(evaluate(noEnd, 'files.use', U(A))).toBe(false)
    const capability = base({ grants: [{ kind: 'capability', capabilityKey: 'newsletter.send', bodyId: BODY_1, resourceId: A, validFrom: bad, validUntil: null, state: 'active' }] })
    expect(evaluate(capability, 'newsletter.send', U(A))).toBe(false)
    const noClock = base({ now: bad, grants: [role('member', BODY_1, A)] })
    expect(evaluate(noClock, 'files.use', U(A))).toBe(false)
    // the floor needs no grant and stays true
    expect(evaluate(noStart, 'idt.public.read', 'customer')).toBe(true)
    // a good window still counts
    expect(evaluate(base({ grants: [role('member', BODY_1, A)] }), 'files.use', U(A))).toBe(true)
  })

  it('expired window and retired role count nothing', () => {
    const expired = base({ grants: [role('member', BODY_1, A, { validUntil: new Date('2026-12-14T09:59:59Z') })] })
    expect(evaluate(expired, 'files.use', U(A))).toBe(false)
    const future = base({ grants: [role('member', BODY_1, A, { validFrom: new Date('2026-12-14T10:00:01Z') })] })
    expect(evaluate(future, 'files.use', U(A))).toBe(false)
    const revoked = base({ grants: [role('member', BODY_1, A, { state: 'revoked' })] })
    expect(evaluate(revoked, 'files.use', U(A))).toBe(false)
    const roles = new Map(vendorRoleFacts())
    roles.set('member', { ...roles.get('member')!, state: 'retired' })
    const retired = base({ roles, grants: [role('member', BODY_1, A)] })
    expect(evaluate(retired, 'files.use', U(A))).toBe(false)
    const unknown = base({ grants: [role('cr_0123456789ab', BODY_1, A)] })
    expect(evaluate(unknown, 'files.use', U(A))).toBe(false)
  })

  it('a treasurer office bundle (body-scope role) carrying fin.expense.approve yields it', () => {
    const roles = new Map(vendorRoleFacts())
    roles.set('ofc_0123456789ab', { capabilityKeys: ['fin.expense.approve', 'fin.ledger.read'], scopeLevel: 'body', state: 'active' })
    const f = base({ roles, grants: [role('ofc_0123456789ab', BODY_1, A)] })
    expect(evaluate(f, 'fin.expense.approve', U(A))).toBe(true)
    expect(evaluate(f, 'fin.expense.approve', 'customer')).toBe(true)
    expect(evaluate(f, 'fin.config.manage', 'customer')).toBe(false)
  })

  it('vorstand (customer scope) yields the retained readers', () => {
    const f = base({ grants: [role('vorstand', VERW, null)] })
    expect(evaluate(f, 'idt.retained.read', 'customer')).toBe(true)
    expect(evaluate(f, 'files.retained.read', 'customer')).toBe(true)
    const member = base({ grants: [role('member', BODY_1, A)] })
    expect(evaluate(member, 'idt.retained.read', 'customer')).toBe(false)
  })

  it('a capability grant carries exactly its key', () => {
    const f = base({ grants: [{ kind: 'capability', capabilityKey: 'newsletter.send', bodyId: BODY_1, resourceId: A, validFrom: new Date('2026-01-01T00:00:00Z'), validUntil: null, state: 'active' }] })
    expect(evaluate(f, 'newsletter.send', U(A))).toBe(true)
    expect(evaluate(f, 'newsletter.send', U(B))).toBe(false)
    expect(evaluate(f, 'newsletter.manage', U(A))).toBe(false)
  })

  it('level c needs a customer-scoped role: a bare capability grant in the administration body never carries one', () => {
    const f = base({ grants: [{ kind: 'capability', capabilityKey: 'idt.settings.manage', bodyId: VERW, resourceId: null, validFrom: new Date('2026-01-01T00:00:00Z'), validUntil: null, state: 'active' }] })
    expect(evaluate(f, 'idt.settings.manage', 'customer')).toBe(false)
    expect(evaluate(f, 'idt.settings.manage', U(A))).toBe(false)
  })

  it('statute-bound facts come from votingUnits and officeUnits, never from grants', () => {
    const grantsOnly = base({ grants: [role('member', BODY_1, A), role('it_admin', VERW, null)] })
    for (const k of ['gov.vote.cast', 'gov.quorum.count', 'gov.office.hold', 'gov.portfolio.hold'] as RightKey[]) expect(evaluate(grantsOnly, k, U(A)), k).toBe(false)
    const voting = base({ votingUnits: new Set([A]) })
    expect(evaluate(voting, 'gov.vote.cast', U(A))).toBe(true)
    expect(evaluate(voting, 'gov.quorum.count', U(A))).toBe(true)
    expect(evaluate(voting, 'gov.vote.cast', U(B))).toBe(false)
    expect(evaluate(voting, 'gov.office.hold', U(A))).toBe(false)
    const office = base({ officeUnits: new Set([A]) })
    expect(evaluate(office, 'gov.office.hold', U(A))).toBe(true)
    expect(evaluate(office, 'gov.portfolio.hold', U(A))).toBe(true)
    expect(evaluate(office, 'gov.vote.cast', U(A))).toBe(false)
    expect(evaluate(voting, 'gov.vote.cast', 'customer')).toBe(false)
  })

  it('a right of a disabled module is false, the floor of the calendar included', () => {
    const f = base({ grants: [role('member', BODY_1, A)], disabledModules: new Set(['publishing', 'calendar']) })
    expect(evaluate(f, 'newsletter.send', U(A))).toBe(false)
    expect(evaluate(f, 'cal.event.view', U(A))).toBe(false)
    expect(evaluate(f, 'cal.event.create', U(A))).toBe(false)
    expect(evaluate(f, 'files.use', U(A))).toBe(true)
    expect(evaluate(f, 'idt.public.read', 'customer')).toBe(true)
    // the meeting rights belong to the governance core and are decided with votes disabled; a poll right is not
    const votes = base({ grants: [role('member', BODY_1, A)], votingUnits: new Set([A]), disabledModules: new Set(['votes']) })
    expect(evaluate(votes, 'gov.vote.cast', U(A))).toBe(true)
    expect(evaluate(votes, 'gov.poll.use', U(A))).toBe(false)
    expect(evaluate({ ...votes, disabledModules: new Set() }, 'gov.poll.use', U(A))).toBe(true)
  })

  it('an inactive account gets the floor only', () => {
    const f = base({ accountActive: false, grants: [role('it_admin', VERW, null), role('member', BODY_1, A)], votingUnits: new Set([A]) })
    expect(evaluate(f, 'idt.public.read', 'customer')).toBe(true)
    expect(evaluate(f, 'cal.event.view', U(A))).toBe(true)
    expect(evaluate(f, 'files.use', U(A))).toBe(false)
    expect(evaluate(f, 'idt.settings.manage', 'customer')).toBe(false)
    expect(evaluate(f, 'gov.vote.cast', U(A))).toBe(false)
  })

  it('an unknown right is false', () => {
    expect(evaluate(base({ grants: [role('it_admin', VERW, null)] }), 'nope.nothing' as RightKey, 'customer')).toBe(false)
  })

  it('without a verwaltung no customer role counts', () => {
    const f = base({ verwaltungBodyId: null, grants: [role('it_admin', VERW, null)] })
    expect(evaluate(f, 'idt.settings.manage', 'customer')).toBe(false)
  })
})

// -----------------------------------------------------------------------------------------------------------------
// The shared fixtures: hand-written expectations that the kernel API parity test (still to come) will replay through its decision point.
// -----------------------------------------------------------------------------------------------------------------
interface FixtureGrant {
  kind: 'role' | 'capability'
  role?: string
  capability?: string
  body: string
  resource: string | null
  validFrom?: string
  validUntil?: string
  state?: string
}
interface FixtureCheck { right: RightKey; scope: string; expect: boolean; pdp: boolean; pdpNote?: string }
interface FixtureCase {
  name: string
  /** the roster row the grant is derived from: the grant role must be what bundleForMembership gives for it */
  derivedFrom?: { type: MembershipType; unitKind: UnitKind; unitRoleKey: string | null }
  grants: FixtureGrant[]
  checks: FixtureCheck[]
  disabledModules?: string[]
  votingUnits?: string[]
  officeUnits?: string[]
  accountActive?: boolean
  roleStates?: Record<string, 'active' | 'retired'>
}
interface Fixture {
  now: string
  verwaltungBodyId: string
  bodies: Record<string, string>
  units: Record<string, { id: string; body: string }>
  customRoles: Record<string, { capabilityKeys: string[]; scopeLevel: 'body' | 'customer'; state: 'active' | 'retired' }>
  cases: FixtureCase[]
}

describe('evaluateAnywhere', () => {
  const UNIT_LEVEL: RightKey[] = ['idt.role.manage', 'idt.invite.send', 'idt.structure.manage']

  it('a body admin of one committee holds the unit-level admin rights anywhere, though not at scope customer', () => {
    const f = base({ grants: [role('body_admin', BODY_1, A)] })
    for (const r of UNIT_LEVEL) {
      expect(evaluate(f, r, 'customer'), `${r} customer`).toBe(false)
      expect(evaluateAnywhere(f, r), r).toBe(true)
    }
  })

  it('a plain member, a person with no grant and an inactive account hold none of them anywhere', () => {
    for (const r of UNIT_LEVEL) {
      expect(evaluateAnywhere(base({ grants: [role('member', BODY_1, null)] }), r), `member ${r}`).toBe(false)
      expect(evaluateAnywhere(base(), r), `nobody ${r}`).toBe(false)
      expect(evaluateAnywhere(base({ grants: [role('body_admin', BODY_1, A)], accountActive: false }), r), `inactive ${r}`).toBe(false)
    }
  })

  it('a grant in a body that holds no committee, a retired role and a grant outside its window give nothing', () => {
    expect(evaluateAnywhere(base({ grants: [role('body_admin', BODY_2, null)] }), 'idt.role.manage')).toBe(false)
    const retired = vendorRoleFacts()
    retired.set('body_admin', { ...retired.get('body_admin')!, state: 'retired' })
    expect(evaluateAnywhere(base({ roles: retired, grants: [role('body_admin', BODY_1, A)] }), 'idt.role.manage')).toBe(false)
    expect(evaluateAnywhere(base({ grants: [role('body_admin', BODY_1, A, { validUntil: new Date('2026-06-01T00:00:00Z') })] }), 'idt.role.manage')).toBe(false)
  })

  it('a right of a disabled module is false anywhere', () => {
    const right = RIGHTS.find((r) => r.moduleKey !== null && r.level === 'u' && !r.statuteBound)!
    const f = base({ grants: [{ kind: 'capability', capabilityKey: right.key, bodyId: BODY_1, resourceId: A, validFrom: new Date('2026-01-01T00:00:00Z'), validUntil: null, state: 'active' }] })
    expect(evaluateAnywhere(f, right.key)).toBe(true)
    expect(evaluateAnywhere({ ...f, disabledModules: new Set([right.moduleKey!]) }, right.key)).toBe(false)
  })

  it('is a superset of the customer answer for every right, and the roster facts are asked per committee', () => {
    const f = base({ grants: [role('council_admin', VERW, null)], officeUnits: new Set([A]) })
    const heldAtCustomer = RIGHTS.filter((r) => evaluate(f, r.key, 'customer'))
    expect(heldAtCustomer.length).toBeGreaterThan(0)
    for (const r of heldAtCustomer) expect(evaluateAnywhere(f, r.key), r.key).toBe(true)
    expect(evaluateAnywhere(f, 'gov.office.hold')).toBe(true)
    expect(evaluateAnywhere(base(), 'gov.office.hold')).toBe(false)
  })
})

describe('parity fixtures', () => {
  const fixture = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'parity-cases.json'), 'utf8')) as Fixture
  const bodyId = (k: string): string => (k === 'verwaltung' ? fixture.verwaltungBodyId : fixture.bodies[k]!)
  const unitId = (k: string): string => fixture.units[k]!.id

  it('holds a meaningful set of cases and checks, with both answers and both pdp flags', () => {
    const checks = fixture.cases.flatMap((c) => c.checks)
    expect(fixture.cases.length).toBeGreaterThanOrEqual(12)
    expect(checks.length).toBeGreaterThanOrEqual(40)
    for (const flag of [true, false]) {
      expect(checks.some((c) => c.expect === flag)).toBe(true)
      expect(checks.some((c) => c.pdp === flag)).toBe(true)
    }
  })

  for (const c of fixture.cases) {
    it(`evaluate answers the fixture: ${c.name}`, () => {
      const roles = vendorRoleFacts()
      for (const [k, v] of Object.entries(fixture.customRoles)) roles.set(k, v)
      for (const [k, state] of Object.entries(c.roleStates ?? {})) roles.set(k, { ...roles.get(k)!, state })
      const facts: Facts = {
        grants: c.grants.map((g) => {
          const base = {
            bodyId: bodyId(g.body), resourceId: g.resource === null ? null : unitId(g.resource),
            validFrom: new Date(g.validFrom ?? '2026-01-01T00:00:00Z'), validUntil: g.validUntil ? new Date(g.validUntil) : null, state: g.state ?? 'active',
          }
          return g.kind === 'role' ? { kind: 'role' as const, roleKey: g.role!, ...base } : { kind: 'capability' as const, capabilityKey: g.capability!, ...base }
        }),
        unitBody: new Map(Object.values(fixture.units).map((u) => [u.id, bodyId(u.body)])),
        verwaltungBodyId: fixture.verwaltungBodyId,
        roles,
        now: new Date(fixture.now),
        disabledModules: new Set(c.disabledModules ?? []),
        votingUnits: new Set((c.votingUnits ?? []).map(unitId)),
        officeUnits: new Set((c.officeUnits ?? []).map(unitId)),
        accountActive: c.accountActive ?? true,
      }
      const wrong = c.checks
        .filter((k) => evaluate(facts, k.right, k.scope === 'customer' ? 'customer' : { unit: unitId(k.scope) }) !== k.expect)
        .map((k) => `${k.right} @ ${k.scope}: expected ${k.expect}`)
      expect(wrong).toEqual([])
    })
  }

  // The kernel decision point asks "is the right held on this resource", with no resource for the customer scope: a grant that
  // NAMES a resource reaches that resource only, so it cannot answer a customer-scope check as true there. evaluate() answers a
  // level-a right for any live grant anywhere (a held-anywhere question the decision point has no query for), so such a check
  // is a fact of the evaluator and is not replayable against the decision point.
  it('a customer-scope check that is true only through grants naming a resource is not replayable against the decision point, and says why', () => {
    const wrong: string[] = []
    let marked = 0
    for (const c of fixture.cases) {
      const standing = c.grants.some((g) => g.resource === null)
      for (const k of c.checks) {
        if (k.scope !== 'customer' || !k.expect || standing) continue
        if (k.pdp) wrong.push(`${c.name}: ${k.right} @ customer`)
        else if (c.grants.length > 0 && c.grants.every((g) => g.resource !== null) && k.pdpNote) marked++
      }
    }
    expect(wrong).toEqual([])
    expect(marked).toBeGreaterThanOrEqual(2)
  })

  // The rule behind the pdp flag: a check is replayed through the decision point (pdp: true) unless it is a floor right (true
  // without any grant), a statute-bound right (a roster fact), or the two models really answer it differently, which a pdpNote
  // names with one of the known reasons. An unexplained pdp: false would let the parity replay skip a disagreement unseen.
  const NOTE_REASONS: Record<string, RegExp> = {
    resource: /^the grant names a resource, so it reaches that resource only/,
    reach: /^a customer-level role held in the administration body reaches every unit here; the decision point answers only in the body the grant is held in/,
    level: /^the two models answer this differently/,
  }

  it('every check the replay skips is a floor right, a statute-bound right, or carries a pdpNote with a known reason', () => {
    const floor = new Set<string>(FLOOR_RIGHTS)
    const unexplained: string[] = []
    for (const c of fixture.cases) {
      for (const k of c.checks) {
        const where = `${c.name}: ${k.right} @ ${k.scope}`
        if (k.pdp) {
          if (k.pdpNote) unexplained.push(`${where}: replayed, so it takes no pdpNote`)
        } else if (!floor.has(k.right) && !rightDef(k.right)?.statuteBound) {
          if (!k.pdpNote) unexplained.push(`${where}: not replayed and neither a floor nor a statute-bound right, so it needs a pdpNote`)
          else if (!Object.values(NOTE_REASONS).some((r) => r.test(k.pdpNote!))) unexplained.push(`${where}: pdpNote gives no known reason`)
        } else if (k.pdpNote) unexplained.push(`${where}: a floor or statute-bound right needs no pdpNote`)
      }
    }
    expect(unexplained).toEqual([])
    const used = fixture.cases.flatMap((c) => c.checks.filter((k) => k.pdpNote).map((k) => k.pdpNote!))
    for (const [name, r] of Object.entries(NOTE_REASONS)) expect(used.some((n) => r.test(n)), `reason ${name} is used by no check`).toBe(true)
  })

  it('the administration body answers the customer-level rights: admin checks are replayed where the two models agree', () => {
    const replayed = (caseName: string) => fixture.cases.find((c) => c.name === caseName)!.checks.filter((k) => k.pdp).map((k) => `${k.right} @ ${k.scope}`)
    expect(replayed('a council admin in the administration body')).toEqual(
      expect.arrayContaining(['idt.person.manage @ customer', 'idt.members.view @ customer', 'idt.protocol.write @ A', 'files.use @ customer', 'idt.settings.manage @ customer']))
    expect(replayed('an it admin')).toEqual(expect.arrayContaining(['idt.settings.manage @ customer', 'idt.retained.read @ customer']))
  })

  it('a bare capability grant of a customer-level right counts nothing in evaluate(), and the fixture says the decision point differs', () => {
    const c = fixture.cases.find((x) => x.name === 'a bare capability grant of a customer-level right')!
    expect(c, 'the fixture case is missing').toBeDefined()
    const k = c.checks.find((x) => x.right === 'idt.person.manage' && x.scope === 'customer')!
    expect(k.expect).toBe(false)
    expect(k.pdp).toBe(false)
    expect(k.pdpNote).toMatch(NOTE_REASONS.level!)
  })

  it('a case derived from a roster row holds the grant that row confers (default, helper, own role)', () => {
    const derived = fixture.cases.filter((c) => c.derivedFrom)
    expect(derived.length).toBeGreaterThanOrEqual(4)
    for (const c of derived) {
      const d = c.derivedFrom!
      const role = c.grants.find((g) => g.kind === 'role')?.role
      expect(role, c.name).toBe(bundleForMembership(d.type, d.unitKind, d.unitRoleKey))
    }
    const keys = derived.map((c) => c.derivedFrom!.unitRoleKey)
    expect(keys).toEqual(expect.arrayContaining([null, 'helper']))
    expect(keys.some((k) => k !== null && k.startsWith('cr_'))).toBe(true)
  })

  it('a customer-scoped role restricted to one unit is not customer-wide, yet still answers every level a right it carries (any live grant)', () => {
    const f = base({ grants: [role('it_admin', VERW, A)] })
    expect(evaluate(f, 'files.use', 'customer')).toBe(true)
    expect(evaluate(f, 'idt.retained.read', 'customer')).toBe(true)
    expect(evaluate(f, 'idt.settings.manage', 'customer')).toBe(false)
    expect(evaluate(f, 'idt.membership.manage', 'customer')).toBe(false)
  })

  it('finance and vorstand held in the administration body answer no unit-level right in a unit they have no membership in', () => {
    for (const r of ['finance', 'vorstand']) {
      const f = base({ grants: [role(r, VERW, null)] })
      expect(evaluate(f, 'gov.nonpublic.read', U(A)), r).toBe(false)
      expect(evaluate(f, 'brd.card.own', U(B)), r).toBe(false)
      expect(evaluate(f, 'idt.retained.read', 'customer'), r).toBe(true)
    }
  })
})
