import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { BUNDLES, CATALOGUE_VERSION, VENDOR_ROLES, bundleForMembership, type MembershipType, type UnitKind } from '../src/bundles.ts'
import { CHECK_MAP, type CheckSite } from '../src/check-map.ts'
import { evaluate, vendorRoleFacts, type Facts, type GrantFact, type RoleFact } from '../src/evaluate.ts'
import {
  OLD_ROLES, OLD_ROLE_BUNDLES, describeGate, gateGroups, legacyDecision, not, type OldRole,
} from '../src/legacy.ts'

// -----------------------------------------------------------------------------------------------------------------
// The equivalence test: for every check site, the old ladder (legacyDecision) against the new rights (evaluate over the
// bundles an old-role holder maps to), for every subset of the 7 old roles, every subset of the groups the site names,
// and every participation kind in every unit kind. Every difference must be a listed, signed-off difference
// (intended-differences.golden.json); an unlisted difference, and a stale golden entry, both fail naming the site.
//
// The old ladder never looked at the committee, so a unit-scoped site is evaluated at the person's OWN committee
// (unit A); a person with no grant in A is what an unplaced or foreign person is in the new model.
// -----------------------------------------------------------------------------------------------------------------

const GOLDEN = join(dirname(fileURLToPath(import.meta.url)), 'intended-differences.golden.json')

const A = '00000000-0000-7000-8000-00000000000a'
const BODY_1 = '00000000-0000-7000-8000-0000000000b1'
const VERW = '00000000-0000-7000-8000-0000000000e0'
const NOW = new Date('2026-12-14T10:00:00Z')

// The flat groups of the old model and what they stand for in the new one. The cutover projects realm roles onto grants; a
// flat group confers no bundle of its own, so `admin` and `it-admin` are not in this table (a holder of such a group alone
// holds the floor only, wherever a gate named the group today). The treasury groups are the other direction: they are derived
// from an office in the person's committee that carries the finance rights, so a holder of one is compared as the office holder.
const TREASURY_ROLE = 'ofc_000000000001'
const GROUP_BUNDLE: Readonly<Record<string, string>> = {
  'ref-finanzen': TREASURY_ROLE, 'ref-finanzen-kv': TREASURY_ROLE, 'ref-finanzen-hv': TREASURY_ROLE,
}
// the flat groups that name the staff of the old ladder: asked at every site, not only at the sites whose gate names them
const STAFF_GROUPS: readonly string[] = ['admin', 'it-admin']

function roleFacts(): Map<string, RoleFact> {
  const roles = vendorRoleFacts()
  roles.set(TREASURY_ROLE, {
    capabilityKeys: ['fin.expense.approve', 'fin.ledger.read', 'fin.config.manage', 'fin.budget.edit', 'fin.budget.approve'], scopeLevel: 'body', state: 'active',
  })
  return roles
}

const grant = (roleKey: string, bodyId: string, resourceId: string | null): GrantFact => ({
  kind: 'role', roleKey, bodyId, resourceId, validFrom: new Date('2026-01-01T00:00:00Z'), validUntil: null, state: 'active',
})

/** One bundle key held by a person: customer-scoped bundles in the administration body, body-scoped ones in the person's committee. */
function grantFor(bundle: string, scopeLevelOf: ReadonlyMap<string, RoleFact>): GrantFact {
  return scopeLevelOf.get(bundle)?.scopeLevel === 'customer' ? grant(bundle, VERW, null) : grant(bundle, BODY_1, A)
}

function factsOf(grants: GrantFact[], roles: Map<string, RoleFact>): Facts {
  return {
    grants, unitBody: new Map([[A, BODY_1]]), verwaltungBodyId: VERW, roles, now: NOW, disabledModules: new Set(),
    votingUnits: new Set(), officeUnits: new Set(), accountActive: true,
  }
}

type Subject =
  | { kind: 'roles'; roles: OldRole[]; groups: string[] }
  | { kind: 'participation'; type: MembershipType; unitKind: UnitKind }
  | { kind: 'unplaced' }

function describeSubject(s: Subject): string {
  switch (s.kind) {
    case 'roles': {
      const r = s.roles.join(' + ')
      return s.groups.length === 0 ? `roles: ${r}` : `groups: ${s.groups.join(' + ')} | roles: ${r}`
    }
    case 'participation': return `participation: ${s.type} in a ${s.unitKind}`
    case 'unplaced': return 'unplaced: realm role member, no placement'
  }
}

function newFacts(s: Subject, roles: Map<string, RoleFact>, groupBundle: Readonly<Record<string, string>> = GROUP_BUNDLE): Facts {
  switch (s.kind) {
    case 'roles': {
      const bundles = new Set<string>()
      for (const r of s.roles) for (const b of OLD_ROLE_BUNDLES[r]) bundles.add(b)
      for (const g of s.groups) { const b = groupBundle[g]; if (b !== undefined) bundles.add(b) }
      return factsOf([...bundles].map((b) => grantFor(b, roles)), roles)
    }
    case 'participation': return factsOf([grant(bundleForMembership(s.type, s.unitKind), BODY_1, A)], roles)
    case 'unplaced': return factsOf([], roles)
  }
}

function oldDecision(s: Subject, site: CheckSite): boolean {
  switch (s.kind) {
    case 'roles': return legacyDecision(s.roles, s.groups, site.legacy)
    // everybody placed or unplaced carries the realm role member today
    case 'participation':
    case 'unplaced': return legacyDecision(['member'], [], site.legacy)
  }
}

function subsets<T>(items: readonly T[]): T[][] {
  const out: T[][] = []
  for (let mask = 1; mask < 1 << items.length; mask++) out.push(items.filter((_, i) => mask & (1 << i)))
  return out
}

const MEMBERSHIP_TYPES: MembershipType[] = ['elected_member', 'employee', 'initiative_member', 'non_voting_helper']
const UNIT_KINDS: UnitKind[] = ['council', 'committee', 'group']

function subjectsFor(site: CheckSite): Subject[] {
  const groupSets: string[][] = [[], ...subsets([...new Set([...gateGroups(site.legacy), ...STAFF_GROUPS])])]
  const out: Subject[] = []
  for (const roles of subsets(OLD_ROLES)) for (const groups of groupSets) out.push({ kind: 'roles', roles, groups })
  for (const type of MEMBERSHIP_TYPES) for (const unitKind of UNIT_KINDS) out.push({ kind: 'participation', type, unitKind })
  out.push({ kind: 'unplaced' })
  return out
}

interface Difference { subject: string; old: boolean; new: boolean }
interface SiteDifferences {
  site: string
  module: string
  right: string
  scope: string
  oldGate: string
  differences: Difference[]
  /** every differing subject, minimal or not: the golden keeps the minimal ones readable and this number exact */
  differingSubjects: number
  /** sha256 over every differing subject with its outcome, minimal or not: pins the identity of the subjects the list does not spell out */
  differingSetSha256: string
}

const tokens = (s: Subject): Set<string> =>
  s.kind === 'roles' ? new Set([...s.roles.map((r) => `r:${r}`), ...s.groups.map((g) => `g:${g}`)]) : new Set([describeSubject(s)])

/** Compute the differences of one site, minimal subjects only (a subject is dropped when a proper subset differs the same way). */
function differencesOf(site: CheckSite, roles: Map<string, RoleFact>): SiteDifferences | null {
  const scope = site.scope === 'unit' ? { unit: A } : ('customer' as const)
  const diffs: { subject: Subject; old: boolean; new: boolean; tok: Set<string> }[] = []
  for (const s of subjectsFor(site)) {
    const o = oldDecision(s, site)
    const n = evaluate(newFacts(s, roles), site.right, scope)
    if (o !== n) diffs.push({ subject: s, old: o, new: n, tok: tokens(s) })
  }
  if (diffs.length === 0) return null
  const minimal = diffs.filter((d) => !diffs.some((e) => e !== d && e.old === d.old && e.new === d.new && e.tok.size < d.tok.size && [...e.tok].every((t) => d.tok.has(t))))
  // participation rows that differ the same way in several unit kinds read as one row
  const list: Difference[] = []
  const merged = new Map<string, { type: string; old: boolean; new: boolean; kinds: UnitKind[] }>()
  for (const d of minimal) {
    if (d.subject.kind !== 'participation') { list.push({ subject: describeSubject(d.subject), old: d.old, new: d.new }); continue }
    const key = `${d.subject.type}|${d.old}|${d.new}`
    const m = merged.get(key) ?? { type: d.subject.type, old: d.old, new: d.new, kinds: [] }
    m.kinds.push(d.subject.unitKind)
    merged.set(key, m)
  }
  for (const m of merged.values()) {
    const where = m.kinds.length === UNIT_KINDS.length ? 'any unit' : `a ${m.kinds.join(' or ')}`
    list.push({ subject: `participation: ${m.type} in ${where}`, old: m.old, new: m.new })
  }
  list.sort((a, b) => Number(b.old) - Number(a.old) || (a.subject < b.subject ? -1 : a.subject > b.subject ? 1 : 0))
  const fullSet = diffs.map((d) => `${describeSubject(d.subject)} | ${d.old} -> ${d.new}`).toSorted()
  const differingSetSha256 = createHash('sha256').update(fullSet.join('\n')).digest('hex')
  return { site: site.site, module: site.module, right: site.right, scope: site.scope, oldGate: describeGate(site.legacy), differences: list, differingSubjects: diffs.length, differingSetSha256 }
}

interface Golden { catalogueVersion: string; notes: string[]; sites: SiteDifferences[] }

const NOTES: string[] = [
  'Each site is a check where the old role ladder and the new rights give a different answer for some kind of person. old = what the code decided before; new = the answer of the rights evaluator over the built-in bundles.',
  'old true, new false: the person loses the right. old false, new true: the person gains it; read these with care when signing off.',
  'roles: realm roles held together. council-admin = council_admin plus member (placed in the own committee); it-admin = it_admin; finance = finance; vorstand = vorstand; auditor = auditor; member = member (placed in the own committee); guest = nothing.',
  'groups: the flat groups admin and it-admin confer no bundle (the cutover projects realm roles; a person in such a group alone holds the floor only, at every site); ref-finanzen, ref-finanzen-kv, ref-finanzen-hv = an office in the own committee that carries the finance rights.',
  'participation: a placed person with the realm role member whose roster row confers the bundle of its membership type (non_voting_helper = helper, every other type = member, in every unit kind: a group keeps member rights for its ordinary members by default; a group may be set to another bundle, which is a deliberate change of that group and not part of this comparison). unplaced: realm role member, no roster row: the floor only.',
  'Unit-scoped sites are evaluated at the person own committee, because the old ladder never looked at the committee.',
  'Only the minimal differing subjects are listed (a role or group set none of whose proper subsets differs the same way). differingSubjects and differingSetSha256 pin the number and the identity of all differing subjects.',
]

function computeAll(): Golden {
  const roles = roleFacts()
  const sites: SiteDifferences[] = []
  for (const c of CHECK_MAP) {
    const d = differencesOf(c, roles)
    if (d) sites.push(d)
  }
  sites.sort((a, b) => (a.site < b.site ? -1 : a.site > b.site ? 1 : 0))
  return { catalogueVersion: CATALOGUE_VERSION, notes: NOTES, sites }
}

/** Canonical text: one site per block, one difference per line, LF, no timestamps. */
function serialize(g: Golden): string {
  const blocks = g.sites.map((s) => {
    const head = [
      `      "site": ${JSON.stringify(s.site)}`,
      `      "module": ${JSON.stringify(s.module)}`,
      `      "right": ${JSON.stringify(s.right)}`,
      `      "scope": ${JSON.stringify(s.scope)}`,
      `      "oldGate": ${JSON.stringify(s.oldGate)}`,
      `      "differingSubjects": ${s.differingSubjects}`,
      `      "differingSetSha256": ${JSON.stringify(s.differingSetSha256)}`,
    ].join(',\n')
    const rows = s.differences.map((d) => `        { "subject": ${JSON.stringify(d.subject)}, "old": ${d.old}, "new": ${d.new} }`).join(',\n')
    return `    {\n${head},\n      "differences": [\n${rows}\n      ]\n    }`
  })
  return `{\n  "catalogueVersion": ${JSON.stringify(g.catalogueVersion)},\n  "notes": [\n${g.notes.map((n) => `    ${JSON.stringify(n)}`).join(',\n')}\n  ],\n  "sites": [\n${blocks.join(',\n')}\n  ]\n}\n`
}

const keyOf = (s: string, d: Difference): string => `${s} | ${d.subject} | old ${d.old} -> new ${d.new}`

/** The set difference in both directions, naming the site. */
export function compareToGolden(actual: Golden, golden: Golden): { unlisted: string[]; stale: string[] } {
  const a = new Map<string, string>()
  const g = new Map<string, string>()
  for (const s of actual.sites) for (const d of s.differences) a.set(keyOf(s.site, d), s.site)
  for (const s of golden.sites) for (const d of s.differences) g.set(keyOf(s.site, d), s.site)
  const unlisted = [...a.keys()].filter((k) => !g.has(k))
  const stale = [...g.keys()].filter((k) => !a.has(k))
  const counts = new Map(actual.sites.map((s) => [s.site, s.differingSubjects]))
  const hashes = new Map(actual.sites.map((s) => [s.site, s.differingSetSha256]))
  for (const s of golden.sites) {
    if (counts.has(s.site) && counts.get(s.site) !== s.differingSubjects) unlisted.push(`${s.site} | differing subjects ${counts.get(s.site)} but the golden signs off ${s.differingSubjects}`)
    else if (hashes.has(s.site) && hashes.get(s.site) !== s.differingSetSha256) unlisted.push(`${s.site} | the set of differing subjects changed (same count, other members)`)
  }
  return { unlisted, stale }
}

const actual = computeAll()

describe('equivalence of the old ladder and the new rights', () => {
  it('the check map is large enough to mean something', () => {
    expect(CHECK_MAP.length).toBeGreaterThan(150)
    expect(actual.sites.length).toBeGreaterThan(20)
  })

  it('the golden file exists and is canonical (a missing or empty golden never passes and is never created implicitly)', () => {
    if (process.env.UPDATE_GOLDEN === '1') writeFileSync(GOLDEN, serialize(actual), 'utf8')
    expect(existsSync(GOLDEN), 'intended-differences.golden.json is missing: generate it with UPDATE_GOLDEN=1 and have it reviewed').toBe(true)
    const text = readFileSync(GOLDEN, 'utf8').replace(/\r\n/g, '\n')
    expect(text.length).toBeGreaterThan(100)
    const golden = JSON.parse(text) as Golden
    expect(golden.sites.length).toBeGreaterThan(0)
    expect(serialize(golden)).toBe(text)
    // the signed-off document pins right, scope, module, oldGate and the set hash of every site WITH a difference, so remapping such a
    // site fails here; a site without a difference is not in the golden and is pinned by check-map.listing.txt (check-map-pin.test.ts)
    expect(text, 'the golden differs from what the check map produces now: review the change and regenerate with UPDATE_GOLDEN=1').toBe(serialize(actual))
  })

  // a real CheckSite is changed in a copy of the map, the golden is computed again from the changed map and must differ in text
  it('remapping a real site that has differences to another right, scope or gate makes the computed golden differ', () => {
    const rolesOf = roleFacts()
    const withDifferences = new Map(actual.sites.map((s) => [s.site, s]))
    const targets = CHECK_MAP.filter((c) => withDifferences.has(c.site))
    expect(targets.length).toBeGreaterThan(20)
    const block = (sites: (SiteDifferences | null)[]): string => serialize({ catalogueVersion: CATALOGUE_VERSION, notes: [], sites: sites.filter((s): s is SiteDifferences => s !== null) })
    for (const c of targets.slice(0, 12)) {
      const pinned = block([withDifferences.get(c.site)!])
      const change = (patch: Partial<CheckSite>): string => block([differencesOf({ ...c, ...patch }, rolesOf)])
      expect(change({}), `unchanged ${c.site}`).toBe(pinned)
      expect(change({ right: c.right === 'idt.settings.manage' ? 'idt.erasure.manage' : 'idt.settings.manage' }), `the right of ${c.site}`).not.toBe(pinned)
      expect(change({ scope: c.scope === 'unit' ? 'customer' : 'unit' }), `the scope of ${c.site}`).not.toBe(pinned)
      expect(change({ legacy: not(c.legacy) }), `the gate of ${c.site}`).not.toBe(pinned)
    }
  })

  it('every difference is a signed-off difference, and no signed-off difference is stale', () => {
    const golden = JSON.parse(readFileSync(GOLDEN, 'utf8').replace(/\r\n/g, '\n')) as Golden
    const { unlisted, stale } = compareToGolden(actual, golden)
    expect(unlisted, `differences between the old ladder and the new rights that the golden does not list:\n${unlisted.join('\n')}`).toEqual([])
    expect(stale, `golden entries that no longer differ:\n${stale.join('\n')}`).toEqual([])
    expect(golden.catalogueVersion).toBe(actual.catalogueVersion)
    expect(golden.notes).toEqual(actual.notes)
  })

  // the rows of a participation type that lost something in a group unit (a non-voting helper keeps the helper bundle by design)
  const groupMemberRows = <T extends { subject: string }>(rows: T[]): T[] =>
    rows.filter((d) => /^participation: \S+ in (any unit|a (\w+ or )?group)$/.test(d.subject) && d.subject !== 'participation: non_voting_helper in any unit')

  it('the signed-off golden holds no gain (old false, new true) and no loss of an ordinary group member', () => {
    const golden = JSON.parse(readFileSync(GOLDEN, 'utf8').replace(/\r\n/g, '\n')) as Golden
    const rows = golden.sites.flatMap((s) => s.differences.map((d) => ({ site: s.site, ...d })))
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.filter((d) => !d.old && d.new).map((d) => `${d.site} | ${d.subject}`)).toEqual([])
    // the default of a group is the member bundle (A14): a group row in the golden would be a loss nobody decided
    expect(groupMemberRows(rows).map((d) => `${d.site} | ${d.subject}`)).toEqual([])
  })

  // differencesOf() merges a participation type that differs in several unit kinds into one subject: `in any unit` (all three) or
  // `in a <kind> or <kind>`; the group is part of the subject only in the second form, and `any unit` always includes it.
  it('the ordinary-group-member guard sees a loss in a group however the rows are merged', () => {
    const row = (subject: string) => ({ site: 's', subject, old: true, new: false })
    for (const subject of ['participation: initiative_member in a group', 'participation: initiative_member in any unit', 'participation: employee in a committee or group', 'participation: elected_member in a council or group']) {
      expect(groupMemberRows([row(subject)]).map((d) => d.subject), subject).toEqual([subject])
    }
    for (const subject of ['participation: non_voting_helper in any unit', 'participation: initiative_member in a committee', 'participation: employee in a council or committee', 'roles: member']) {
      expect(groupMemberRows([row(subject)]), subject).toEqual([])
    }
  })

  it('an unlisted difference fails and names its site; a stale entry fails too', () => {
    const golden = JSON.parse(JSON.stringify(actual)) as Golden
    const victim = golden.sites[0]!
    const dropped = victim.differences.shift()!
    expect(compareToGolden(actual, golden).unlisted.join('\n')).toContain(victim.site)
    victim.differences.unshift(dropped)
    victim.differences.push({ subject: 'roles: guest', old: true, new: false })
    expect(compareToGolden(actual, golden).stale.join('\n')).toContain(victim.site)
  })

  // ----- hand-written anchors, independent of the generated golden (Amendment 8) -----
  const run = (siteSuffix: string, subject: Subject): { old: boolean; new: boolean } => {
    const site = CHECK_MAP.find((c) => c.site.endsWith(siteSuffix))
    expect(site, siteSuffix).toBeDefined()
    const scope = site!.scope === 'unit' ? { unit: A } : ('customer' as const)
    return { old: oldDecision(subject, site!), new: evaluate(newFacts(subject, roleFacts()), site!.right, scope) }
  }
  const roles = (...r: OldRole[]): Subject => ({ kind: 'roles', roles: r, groups: [] })

  it('anchor: a finance-only holder loses the newsletter pages', () => {
    expect(run('routes/newsletter/+page.server.ts#load:load:1', roles('finance'))).toEqual({ old: true, new: false })
    expect(run('routes/newsletter/+page.server.ts#load:load:1', roles('member'))).toEqual({ old: false, new: false })
  })

  it('anchor: a council admin loses protocol writing and newsletter sending, and keeps member rights and management', () => {
    expect(run('routes/api/protocols/+server.ts#POST:POST:1', roles('council-admin'))).toEqual({ old: true, new: false })
    expect(run('routes/api/newsletter/[id]/send-now/+server.ts#POST:POST:1', roles('council-admin'))).toEqual({ old: true, new: false })
    expect(run('routes/api/newsletter/[id]/send-now/+server.ts#POST:POST:1', roles('it-admin'))).toEqual({ old: true, new: true })
    expect(run('routes/files/+page.svelte#script:readonly:1', roles('council-admin'))).toEqual({ old: true, new: true })
    expect(run('routes/api/governance/committees/[id]/members/+server.ts#POST:POST:1', roles('council-admin'))).toEqual({ old: true, new: true })
  })

  it('anchor: a council admin is no longer a retained-record reader; vorstand, finance, auditor and it-admin are', () => {
    const site = 'lib/server/module-karenz/retained/serve.ts#fn:canReadRetained:1'
    expect(run(site, roles('council-admin'))).toEqual({ old: true, new: false })
    for (const r of ['vorstand', 'finance', 'auditor', 'it-admin'] as const) expect(run(site, roles(r)), r).toEqual({ old: true, new: true })
  })

  it('anchor: helpers and advisory members lose member rights', () => {
    const helper: Subject = { kind: 'participation', type: 'non_voting_helper', unitKind: 'committee' }
    expect(run('lib/components/layout/nav-schema.ts#nav:/files', helper)).toEqual({ old: true, new: false })
    expect(run('routes/api/board/+server.ts#GET:GET:1', helper)).toEqual({ old: true, new: true }) // the helper bundle keeps the board
    expect(run('lib/components/layout/nav-schema.ts#nav:/', helper)).toEqual({ old: true, new: true })
  })

  it('anchor: the legacy default row (unelected, voting) keeps member rights in every unit kind, a group included', () => {
    for (const unitKind of UNIT_KINDS) {
      const s: Subject = { kind: 'participation', type: 'initiative_member', unitKind }
      expect(run('lib/components/layout/nav-schema.ts#nav:/files', s), unitKind).toEqual({ old: true, new: true })
      expect(run('lib/components/layout/nav-schema.ts#nav:/tasks', s), unitKind).toEqual({ old: true, new: true })
    }
  })

  // A14: a group that was set to another bundle for its ordinary members is a deliberate change of that group; what it
  // then loses is exactly the difference of the chosen bundle, and it is never part of the signed-off default comparison.
  it('anchor: a group set to the helper bundle loses member functions, one set to its own role holds that role only', () => {
    const ownRole = 'cr_00000000000a'
    const withBundle = (unitRoleKey: string): { old: boolean; new: boolean } => {
      const site = CHECK_MAP.find((c) => c.site.endsWith('lib/components/layout/nav-schema.ts#nav:/files'))!
      const roles = roleFacts()
      roles.set(ownRole, { capabilityKeys: ['brd.card.be_assigned'], scopeLevel: 'body', state: 'active' })
      const facts = factsOf([grant(bundleForMembership('initiative_member', 'group', unitRoleKey), BODY_1, A)], roles)
      return { old: legacyDecision(['member'], [], site.legacy), new: evaluate(facts, site.right, 'customer') }
    }
    expect(withBundle('member')).toEqual({ old: true, new: true })
    expect(withBundle('helper')).toEqual({ old: true, new: false })
    expect(withBundle('initiative_member')).toEqual({ old: true, new: false })
    expect(withBundle(ownRole)).toEqual({ old: true, new: false })
  })

  it('anchor: an unplaced person sees the public pages only', () => {
    const unplaced: Subject = { kind: 'unplaced' }
    expect(run('lib/components/layout/nav-schema.ts#nav:/', unplaced)).toEqual({ old: true, new: true })
    expect(run('lib/components/layout/nav-schema.ts#nav:/committees', unplaced)).toEqual({ old: true, new: true })
    for (const s of ['#nav:/files', '#nav:/members', '#nav:/tasks', '#nav:/messages']) expect(run(s, unplaced), s).toEqual({ old: true, new: false })
  })

  it('anchor: a guest keeps the guest pages and nothing else', () => {
    expect(run('lib/components/layout/nav-schema.ts#nav:/calendar', roles('guest'))).toEqual({ old: true, new: true })
    expect(run('lib/components/layout/nav-schema.ts#nav:/members', roles('guest'))).toEqual({ old: false, new: false })
  })

  it('anchor: the guest-only sites: a person with any role beyond guest passes, a bare guest does not', () => {
    expect(run('routes/api/files/upload-chunk/+server.ts#fn:requireWrite:1', roles('guest'))).toEqual({ old: false, new: false })
    expect(run('routes/api/files/upload-chunk/+server.ts#fn:requireWrite:1', roles('member'))).toEqual({ old: true, new: true })
    expect(run('routes/api/files/upload-chunk/+server.ts#fn:requireWrite:1', roles('guest', 'member'))).toEqual({ old: true, new: true })
  })

  it('anchor: the content instagram right is nobody today and stays nobody for the it-admin', () => {
    expect(run('lib/server/content/route-auth.ts#fn:requireContentPublishInstagram:1', roles('it-admin'))).toEqual({ old: false, new: false })
  })

  it('anchor: the finance configuration gate names the flat groups admin and it-admin, and no bundle holds fin.config.manage yet', () => {
    const site = 'modules/finance/src/http/routes.ts#fn:isFinanceConfigAdmin:1'
    expect(CHECK_MAP.find((c) => c.site === site)?.right).toBe('fin.config.manage')
    for (const g of ['admin', 'it-admin']) expect(run(site, { kind: 'roles', roles: ['guest'], groups: [g] }), g).toEqual({ old: true, new: false })
    // the realm role it-admin never opened this gate (the leaf asks for the group), and still does not
    expect(run(site, roles('it-admin'))).toEqual({ old: false, new: false })
  })

  it('anchor: the finance helpers answer false for the finance role, the auditor and the it-admin, as they do today', () => {
    for (const r of ['finance', 'auditor', 'it-admin'] as const) {
      expect(run('lib/auth/group-helpers.ts#fn:canApproveAny:1', roles(r)), r).toEqual({ old: false, new: false })
      expect(run('routes/+page.server.ts#load:load:3', roles(r)), r).toEqual({ old: false, new: false })
    }
  })

  // The operator's rule for the switch-over: vorstand, finance, auditor and it-admin keep exactly today's rights, so a
  // WIDER row for them is a defect to narrow. An approval is a site (suffix) plus the holder, named here and nowhere else.
  const APPROVED_WIDENINGS: readonly { site: string; holder: string }[] = []
  const PROTECTED: readonly OldRole[] = ['vorstand', 'finance', 'auditor', 'it-admin']

  // A holder of a staff group alone, with the realm default role guest, is asked at EVERY site (see STAFF_GROUPS).
  const PROTECTED_GROUPS = ['it-admin']
  const holderOf = (r: OldRole): { holder: string; subject: Subject } => ({ holder: r, subject: { kind: 'roles', roles: [r], groups: [] } })
  const groupHolderOf = (g: string): { holder: string; subject: Subject } => ({ holder: `group ${g}`, subject: { kind: 'roles', roles: ['guest'], groups: [g] } })
  const protectedHolders = (): { holder: string; subject: Subject }[] => [...PROTECTED.map(holderOf), ...PROTECTED_GROUPS.map(groupHolderOf)]

  /** Every row where a holder gets a right the old ladder did not give it, at every check site. */
  const gainsOf = (holders: { holder: string; subject: Subject }[], groupBundle: Readonly<Record<string, string>> = GROUP_BUNDLE): string[] => {
    const rolesOf = roleFacts()
    const gains: string[] = []
    for (const site of CHECK_MAP) {
      const scope = site.scope === 'unit' ? { unit: A } : ('customer' as const)
      // a grant is an OR over the held bundles, so one holder at a time finds every gain
      for (const { holder, subject } of holders) {
        if (oldDecision(subject, site) || !evaluate(newFacts(subject, rolesOf, groupBundle), site.right, scope)) continue
        if (APPROVED_WIDENINGS.some((a) => site.site.endsWith(a.site) && a.holder === holder)) continue
        gains.push(`${site.site} | ${site.right} | ${holder}`)
      }
    }
    return gains
  }

  it('no protected role, and no holder of a staff group alone, gains a right the old ladder did not give it, unless the gain is approved by name', () => {
    const gains = gainsOf([...PROTECTED.map(holderOf), ...STAFF_GROUPS.map(groupHolderOf)])
    expect(gains, `rows where a protected holder gains a right (narrow the bundle or approve it by name):\n${gains.join('\n')}`).toEqual([])
  })

  it('anchor: a gain of a holder of a staff group alone is reported, so the guard can fail for this holder class', () => {
    // had the cutover turned the flat group into the it_admin bundle, this holder would gain the pages the old ladder gave only to the realm role
    const gains = gainsOf([groupHolderOf('it-admin')], { 'it-admin': 'it_admin' })
    expect(gains.length).toBeGreaterThan(100)
    expect(gains.some((g) => g.includes('lib/modules/manifests/core.ts#page:systemstatus | idt.system.read | group it-admin'))).toBe(true)
    // with the model of the cutover (a flat group confers no bundle) nobody gains
    expect(gainsOf([groupHolderOf('it-admin'), groupHolderOf('admin')])).toEqual([])
  })

  // The symmetric rule: a LOSS of a right for a protected role is as much a defect as a gain, so none may go unlisted. Every
  // loss that remains is named here by site (suffix) and holder (a role, or a flat group mapping to a protected role) with a one-line reason, and waits for the operator's decision at
  // G1 (narrow the bundle, or accept the loss by name). An entry whose loss no longer exists is stale and fails too.
  const R_NEWSLETTER = 'newsletter moves off finance: the old gate is the finance realm role; the new right is held by marketing and it_admin; decision at G1'
  const R_AUDITOR_FILES = 'the old gate is guest-only; the auditor bundle has no files.use; decision at G1'
  const R_AUDITOR_CAL = 'the old gate is guest-only; the auditor bundle has no cal.event.create; decision at G1'
  const R_FIN_CONFIG = 'the old finance configuration gate names the flat group it-admin; no vendor bundle holds fin.config.manage until F3 and a flat group confers no bundle; decision at G1'
  const R_ITADMIN_GROUP = 'the old gate names the flat group it-admin; the cutover projects realm roles and a flat group confers no bundle; decision at G1'
  const PENDING_G1_LOSSES: readonly { site: string; holder: string; reason: string }[] = [
    { site: 'gremion-ui/src/routes/+page.svelte#script:isStaff:1', holder: 'group it-admin', reason: R_ITADMIN_GROUP },
    { site: 'modules/finance/src/http/routes.ts#fn:isFinanceConfigAdmin:1', holder: 'group it-admin', reason: R_FIN_CONFIG },
    { site: 'modules/content/app/lib/server/content/route-auth.ts#fn:requireContentAuthor:1', holder: 'group it-admin', reason: R_ITADMIN_GROUP },
    { site: 'modules/content/app/lib/server/content/route-auth.ts#fn:requireContentPublish:1', holder: 'group it-admin', reason: R_ITADMIN_GROUP },
    { site: 'gremion-ui/src/routes/api/protocols/[id]/wopi-token/+server.ts#GET:GET:1', holder: 'auditor', reason: R_AUDITOR_FILES },
    { site: 'modules/calendar/app/routes/calendar/+page.svelte#script:readonly:1', holder: 'auditor', reason: R_AUDITOR_CAL },
    { site: 'modules/files/app/routes/api/files/[...path]/+server.ts#fn:isGuestOnly:1', holder: 'auditor', reason: R_AUDITOR_FILES },
    { site: 'modules/files/app/routes/api/files/upload-chunk/+server.ts#fn:requireWrite:1', holder: 'auditor', reason: R_AUDITOR_FILES },
    { site: 'modules/files/app/routes/files/+page.svelte#script:readonly:1', holder: 'auditor', reason: R_AUDITOR_FILES },
    { site: 'modules/files/app/routes/files/[...path]/+page.server.ts#fn:requireFolderThere:1', holder: 'auditor', reason: R_AUDITOR_FILES },
    { site: 'modules/files/app/routes/files/[...path]/+page.svelte#script:readonly:1', holder: 'auditor', reason: R_AUDITOR_FILES },
    { site: 'modules/publishing/app/lib/modules/manifests/newsletter.ts#nav:/newsletter', holder: 'finance', reason: R_NEWSLETTER },
    { site: 'modules/publishing/app/lib/modules/manifests/newsletter.ts#page:newsletter', holder: 'finance', reason: R_NEWSLETTER },
    { site: 'modules/publishing/app/routes/api/newsletter/+server.ts#GET:GET:1', holder: 'finance', reason: R_NEWSLETTER },
    { site: 'modules/publishing/app/routes/api/newsletter/+server.ts#POST:POST:1', holder: 'finance', reason: R_NEWSLETTER },
    { site: 'modules/publishing/app/routes/api/newsletter/[id]/+server.ts#fn:requireFinance:1', holder: 'finance', reason: R_NEWSLETTER },
    { site: 'modules/publishing/app/routes/api/newsletter/[id]/preview/+server.ts#GET:GET:1', holder: 'finance', reason: R_NEWSLETTER },
    { site: 'modules/publishing/app/routes/api/newsletter/[id]/wopi-token/+server.ts#GET:GET:1', holder: 'finance', reason: R_NEWSLETTER },
    { site: 'modules/publishing/app/routes/api/newsletter/lists/+server.ts#GET:GET:1', holder: 'finance', reason: R_NEWSLETTER },
    { site: 'modules/publishing/app/routes/api/newsletter/lists/+server.ts#POST:POST:1', holder: 'finance', reason: R_NEWSLETTER },
    { site: 'modules/publishing/app/routes/api/newsletter/lists/[id]/+server.ts#DELETE:DELETE:1', holder: 'finance', reason: R_NEWSLETTER },
    { site: 'modules/publishing/app/routes/api/newsletter/lists/[id]/members/+server.ts#GET:GET:1', holder: 'finance', reason: R_NEWSLETTER },
    { site: 'modules/publishing/app/routes/api/newsletter/lists/[id]/members/+server.ts#POST:POST:1', holder: 'finance', reason: R_NEWSLETTER },
    { site: 'modules/publishing/app/routes/api/newsletter/lists/[id]/members/[memberId]/+server.ts#DELETE:DELETE:1', holder: 'finance', reason: R_NEWSLETTER },
    { site: 'modules/publishing/app/routes/newsletter/+page.server.ts#load:load:1', holder: 'finance', reason: R_NEWSLETTER },
    { site: 'modules/publishing/app/routes/newsletter/[id]/+page.server.ts#load:load:1', holder: 'finance', reason: R_NEWSLETTER },
    { site: 'modules/publishing/app/routes/newsletter/[id]/preview/+page.server.ts#load:load:1', holder: 'finance', reason: R_NEWSLETTER },
    { site: 'modules/publishing/app/routes/newsletter/lists/+page.server.ts#load:load:1', holder: 'finance', reason: R_NEWSLETTER },
    { site: 'modules/publishing/app/routes/newsletter/lists/[id]/+page.server.ts#load:load:1', holder: 'finance', reason: R_NEWSLETTER },
    { site: 'modules/publishing/app/routes/newsletter/new/+page.server.ts#load:load:1', holder: 'finance', reason: R_NEWSLETTER },
  ]

  const protectedLosses = (): string[] => {
    const rolesOf = roleFacts()
    const losses = new Set<string>()
    for (const site of CHECK_MAP) {
      const scope = site.scope === 'unit' ? { unit: A } : ('customer' as const)
      // each holder alone: a loss of a set that adds another role (council-admin, say) belongs to that role, and the guest-only
      // gates already answer false for a bare guest, so the holder alone is the whole question
      for (const { holder, subject } of protectedHolders()) {
        if (oldDecision(subject, site) && !evaluate(newFacts(subject, rolesOf), site.right, scope)) losses.add(`${site.site} | ${site.right} | ${holder}`)
      }
    }
    return [...losses].toSorted()
  }

  it('no protected role loses a right the old ladder gave it, unless the loss is listed by site and role for the G1 decision', () => {
    const listed = (key: string): boolean => PENDING_G1_LOSSES.some((l) => key.startsWith(`${CHECK_MAP.find((c) => c.site.endsWith(l.site))?.site} | `) && key.endsWith(` | ${l.holder}`))
    const unlisted = protectedLosses().filter((k) => !listed(k))
    expect(unlisted, `rows where a protected role loses a right (narrow the bundle or list the loss for G1 with a reason):\n${unlisted.join('\n')}`).toEqual([])
  })

  it('the pending G1 loss list is exact: real sites, a reason each, no stale and no duplicate entry', () => {
    const losses = protectedLosses()
    const stale: string[] = []
    const seen = new Set<string>()
    for (const l of PENDING_G1_LOSSES) {
      const matches = CHECK_MAP.filter((c) => c.site.endsWith(l.site))
      expect(matches.length, `${l.site} must name exactly one check site`).toBe(1)
      expect(protectedHolders().map((h) => h.holder), l.holder).toContain(l.holder)
      expect(l.reason.length, `${l.site} needs a reason`).toBeGreaterThan(10)
      expect(l.reason, `${l.site}: one line`).not.toMatch(/[\r\n]/)
      const id = `${matches[0]!.site} | ${matches[0]!.right} | ${l.holder}`
      expect(seen.has(id), `duplicate entry ${id}`).toBe(false)
      seen.add(id)
      if (!losses.includes(id)) stale.push(id)
    }
    expect(stale, `listed losses that no longer exist:\n${stale.join('\n')}`).toEqual([])
  })

  // Every right the it_admin bundle holds that no check site names is a right nothing compares: a gain there would go unseen.
  // They are listed here by name and asserted exact, so a new unchecked right in the bundle fails until it is read and listed.
  const IT_ADMIN_RIGHTS_NO_CHECK_SITE: readonly string[] = [
    // roster-held or new rights with no old check site: nothing is compared, so the bundle's reach here is the design's, not today's
    'brd.board.administer', 'brd.card.be_assigned', 'brd.card.own',
    'gov.agenda_item.propose', 'gov.meeting.chair', 'gov.motion.propose', 'gov.nonpublic.read', 'gov.protocol.take',
    'idt.body.read', 'idt.grant.manage', 'idt.grant.read', 'idt.invite.send',
  ]

  it('every it_admin right that no check site covers is on the named list, and the list holds nothing else', () => {
    const covered = new Set<string>(CHECK_MAP.map((c) => c.right))
    const uncovered = BUNDLES.it_admin.filter((k) => !covered.has(k)).toSorted()
    expect(uncovered, 'it_admin rights without a check site: cover them in the check map or list them by name').toEqual([...IT_ADMIN_RIGHTS_NO_CHECK_SITE].toSorted())
  })

  it('the vendor role bundles that match no check site are exactly the three whose rights no gate checks yet', () => {
    const used = new Set<string>()
    for (const c of CHECK_MAP) for (const r of VENDOR_ROLES) if (BUNDLES[r.key].includes(c.right)) used.add(r.key)
    const unused = VENDOR_ROLES.map((r) => r.key).filter((k) => !used.has(k)).toSorted()
    expect(unused).toEqual(['chair', 'initiative_lead', 'initiative_member'])
  })
})
