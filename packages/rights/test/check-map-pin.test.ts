import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { CHECK_MAP, type CheckSite } from '../src/check-map.ts'
import { describeGate, not } from '../src/legacy.ts'
import { ROOT, pathOf, scan } from './scan.ts'

// -----------------------------------------------------------------------------------------------------------------
// The check map is held per GATE, not per file. Two pins, both readable and reviewed:
//   1. check-map.listing.txt lists every site with its module, right, scope and old gate. Dropping a site, or mapping one to
//      another right, scope or gate, changes the text and fails until the listing is regenerated (UPDATE_GOLDEN=1) and read.
//   2. Per file, the role and group gates the source scan finds are compared with the sites the map holds for that file. A hit
//      line that is not a gate is named below, exactly, with its reason; a site whose gate the scan cannot see is named too.
// -----------------------------------------------------------------------------------------------------------------

const LISTING = join(dirname(fileURLToPath(import.meta.url)), 'check-map.listing.txt')

const LISTING_HEADER = [
  '# The check map, site by site: site | module | right | scope | old gate.',
  '# Reviewed text: a change of any column (or a dropped or added site) must be read and regenerated with UPDATE_GOLDEN=1.',
]

function listingOf(map: readonly CheckSite[]): string {
  const rows = map.map((c) => `${c.site} | ${c.module} | ${c.right} | ${c.scope} | ${describeGate(c.legacy)}`)
  return `${[...LISTING_HEADER, ...rows].join('\n')}\n`
}

/** A scan hit that is not a decision of its own: vocabulary, a label, a constant, an evaluator of declarations. */
interface NotGate { file: string; line: string; reason: string }

const NOT_GATES: readonly NotGate[] = [
  { file: 'gremion-ui/src/lib/modules/manifests/core.ts', line: "groups: { admin: 'admin', itAdmin: 'it-admin' },", reason: 'the names of the two staff groups handed to the capability map: vocabulary' },
  { file: 'modules/content/app/lib/modules/manifests/content.ts', line: "itAdmin: 'it-admin',", reason: 'a group name in the content capability declaration: vocabulary' },
  { file: 'gremion-ui/src/lib/components/layout/nav-schema.ts', line: 'if (item.role && !hasRole(roles, item.role)) return false;', reason: 'the evaluator of the declared nav roles: each declared role is a #nav site' },
  { file: 'gremion-ui/src/lib/components/layout/nav-schema.ts', line: 'if (item.needs && !helpers.hasAny(...item.needs)) return false;', reason: 'the evaluator of a nav needs list; no item in the tree declares one (asserted below)' },
  { file: 'gremion-ui/src/lib/server/search/palette-search.ts', line: "const members = canAccess(roles, 'members', pageAccess)", reason: 'evaluator of the declared members page: its #page site decides' },
  { file: 'gremion-ui/src/lib/server/search/palette-search.ts', line: "const calendar = calendarOn && pageAccess['calendar'] !== undefined && canAccess(roles, 'calendar', pageAccess)", reason: 'evaluator of the declared calendar page: its #page site decides' },
  { file: 'gremion-ui/src/lib/server/tenant/provisioner/council-verify.ts', line: "export const COUNCIL_SWITCH_ROLES: readonly string[] = ['council-admin', 'it-admin']", reason: 'the role list that councilAdminStanding checks against: the gate is the check, mapped as a site' },
  { file: 'gremion-ui/src/lib/auth/group-helpers.ts', line: 'const hasGroup = (g: string) => groups.has(g);', reason: 'the helper internals; the five capability helpers are the sites' },
  { file: 'gremion-ui/src/lib/auth/group-helpers.ts', line: 'const hasCapability = (id: CapabilityId) => hasAny(...(capabilities[id] ?? []));', reason: 'the helper internals; the five capability helpers are the sites' },
  { file: 'gremion-ui/src/routes/+page.svelte', line: "let councilAdmin = $derived(termFor(terms, 'councilAdmin', ROLE_LABELS['council-admin']))", reason: 'a label lookup' },
  { file: 'gremion-ui/src/routes/members/committees/[id]/protokolle/[protocolId]/+page.server.ts', line: 'kc.listRealmRoleMembers(Role.CouncilAdmin),', reason: 'a display list of the holders of a role, not a gate' },
  { file: 'gremion-ui/src/routes/members/committees/[id]/protokolle/[protocolId]/+page.server.ts', line: 'kc.listRealmRoleMembers(Role.ITAdmin),', reason: 'a display list of the holders of a role, not a gate' },
  { file: 'gremion-ui/src/routes/api/members/[handle]/status/+server.ts', line: 'const RANKED_ROLES: ReadonlySet<Role> = new Set([Role.ITAdmin, Role.CouncilAdmin, Role.Finance, Role.Member, Role.Guest])', reason: 'the ranked role set used by the rank loop below' },
  { file: 'gremion-ui/src/routes/api/members/[handle]/status/+server.ts', line: 'if (RANKED_ROLES.has(r.name as Role) && !hasRole(user.roles, r.name as Role)) {', reason: 'the rank loop: a comparison with the target, held by TARGET_DEPENDENT_GATES, not a gate of the caller alone' },
  { file: 'modules/files/app/lib/server/files/retained-sink.ts', line: "export const RETAINED_OPTIONAL_ROLES = ['finance', 'auditor'] as const", reason: 'vocabulary: the reader roles a realm may lack' },
  { file: 'modules/handover/app/lib/server/handover/access.ts', line: "export const HANDOVER_ADMIN_ROLE = 'it-admin'", reason: 'the constant of the gate in createHandoverAccess' },
  { file: 'modules/files/app/routes/files/groups/[group]/+page.svelte', line: 'user.roles.includes(Role.ITAdmin)', reason: 'the second operand of the one gate on the line above (council admin or it admin)' },
]

/** Sites the source scan cannot see a hit for: their gate is not spelled in the file. */
const ZERO_HIT_SITES: readonly { site: string; reason: string }[] = [
  { site: 'gremion-ui/src/routes/settings/zugriffsprotokoll/+page.server.ts#load:load:1', reason: 'reads the layout role flag through parent()' },
  { site: 'gremion-ui/src/routes/settings/compliance/print/+page.server.ts#load:load:1', reason: 'reads the layout role flag through parent()' },
  { site: 'gremion-ui/src/routes/settings/compliance/verzeichnis-print/+page.server.ts#load:load:1', reason: 'reads the layout role flag through parent()' },
  ...['canApproveAny', 'canEditBudget', 'canApproveBudget', 'canConfigureFints', 'canManageSubOrgs'].map((fn) => ({
    site: `gremion-ui/src/lib/auth/group-helpers.ts#fn:${fn}:1`, reason: 'a helper bound to a capability id: the gate is the capability lookup, no role or group name is spelled here',
  })),
]

/**
 * Compare, per mapped file, the gates the scan finds with the sites the map holds. Pure, so the mutation tests below can feed it
 * a changed map or a changed source. Returns one line per problem, each naming its file.
 */
function accountGates(
  hitTexts: ReadonlyMap<string, readonly string[]>, map: readonly CheckSite[], notGates: readonly NotGate[], zeroHit: readonly { site: string }[],
): string[] {
  const problems: string[] = []
  const sitesByFile = new Map<string, string[]>()
  for (const c of map) sitesByFile.set(pathOf(c.site), [...(sitesByFile.get(pathOf(c.site)) ?? []), c.site])
  const ids = new Set(map.map((c) => c.site))
  for (const z of zeroHit) if (!ids.has(z.site)) problems.push(`${pathOf(z.site)}: the no-hit site ${z.site} is not in the check map`)
  const zero = new Set(zeroHit.map((z) => z.site))
  for (const n of notGates) {
    const occurrences = (hitTexts.get(n.file) ?? []).filter((t) => t === n.line).length
    if (occurrences !== 1) problems.push(`${n.file}: the named non-gate hit \`${n.line}\` occurs ${occurrences} times, exactly one is expected`)
  }
  for (const [file, sites] of sitesByFile) {
    const named = new Set(notGates.filter((n) => n.file === file).map((n) => n.line))
    const gateHits = (hitTexts.get(file) ?? []).filter((t) => !named.has(t))
    const gateSites = sites.filter((s) => !zero.has(s))
    if (gateHits.length !== gateSites.length) {
      problems.push(`${file}: the source holds ${gateHits.length} gate hit(s), the check map ${gateSites.length} site(s)\n  hits:  ${gateHits.join('\n         ')}\n  sites: ${gateSites.map((s) => s.slice(file.length + 1)).join(', ')}`)
    }
  }
  return problems
}

describe('check map pin', () => {
  const { hitTexts } = scan()
  const mapPaths = [...new Set(CHECK_MAP.map((c) => pathOf(c.site)))]

  it('the listing exists and is exactly what the check map says (a drop, a remap or an added site fails until it is read and regenerated)', () => {
    if (process.env.UPDATE_GOLDEN === '1') writeFileSync(LISTING, listingOf(CHECK_MAP), 'utf8')
    expect(existsSync(LISTING), 'check-map.listing.txt is missing: generate it with UPDATE_GOLDEN=1 and have it read').toBe(true)
    const pinned = readFileSync(LISTING, 'utf8').replace(/\r\n/g, '\n')
    const now = listingOf(CHECK_MAP)
    const was = new Set(pinned.split('\n'))
    const is = new Set(now.split('\n'))
    const changed = [...[...was].filter((l) => !is.has(l)).map((l) => `- ${l}`), ...[...is].filter((l) => !was.has(l)).map((l) => `+ ${l}`)]
    expect(changed, 'the check map differs from check-map.listing.txt; review and regenerate with UPDATE_GOLDEN=1').toEqual([])
    expect(now).toBe(pinned)
  })

  // The mutation guards run on real CheckSites: each changes one site (or drops it) and must change the listing.
  it('the listing sees a dropped site, and a site mapped to another right, scope, module or gate', () => {
    const pinned = listingOf(CHECK_MAP)
    CHECK_MAP.forEach((c, i) => {
      const without = CHECK_MAP.filter((_, j) => j !== i)
      expect(listingOf(without), `dropping ${c.site}`).not.toBe(pinned)
      const mutate = (patch: Partial<CheckSite>): readonly CheckSite[] => CHECK_MAP.map((x, j) => (j === i ? { ...x, ...patch } : x))
      expect(listingOf(mutate({ right: c.right === 'idt.settings.manage' ? 'idt.erasure.manage' : 'idt.settings.manage' })), `remapping the right of ${c.site}`).not.toBe(pinned)
      expect(listingOf(mutate({ scope: c.scope === 'unit' ? 'customer' : 'unit' })), `remapping the scope of ${c.site}`).not.toBe(pinned)
      expect(listingOf(mutate({ module: `${c.module}x` })), `remapping the module of ${c.site}`).not.toBe(pinned)
      expect(listingOf(mutate({ legacy: not(c.legacy) })), `remapping the gate of ${c.site}`).not.toBe(pinned)
    })
  })

  it('the listing has one line per site, no site twice', () => {
    const rows = readFileSync(LISTING, 'utf8').split('\n').filter((l) => l !== '' && !l.startsWith('#'))
    expect(rows.length).toBe(CHECK_MAP.length)
    expect(new Set(rows.map((r) => r.split(' | ')[0])).size).toBe(rows.length)
  })

  it('in every mapped file the gates the scan finds are exactly the sites the map holds, but for the named hits that are not gates', () => {
    expect(accountGates(hitTexts, CHECK_MAP, NOT_GATES, ZERO_HIT_SITES)).toEqual([])
  })

  it('the named non-gate hits and no-hit sites are real: a reason each, one line, a mapped file', () => {
    const paths = new Set(mapPaths)
    for (const n of NOT_GATES) {
      expect(paths.has(n.file), `${n.file} is not a mapped file`).toBe(true)
      expect(n.reason.length, n.line).toBeGreaterThan(10)
    }
    for (const z of ZERO_HIT_SITES) expect(z.reason.length, z.site).toBeGreaterThan(10)
    expect(new Set(NOT_GATES.map((n) => `${n.file}\n${n.line}`)).size).toBe(NOT_GATES.length)
  })

  it('no nav item in the tree declares a needs list (the evaluator hit above is then no gate)', () => {
    const files = ['gremion-ui/src/lib/components/layout/nav-schema.ts', ...mapPaths.filter((p) => /\/manifests\/[^/]+\.ts$/.test(p))]
    for (const f of files) expect(readFileSync(join(ROOT, f), 'utf8').match(/\bneeds\s*:\s*\[/g) ?? [], f).toEqual([])
  })

  // The three mutations a reviewer applied by hand, on the real scan and the real map.
  const gateSitesOf = (file: string): string[] => CHECK_MAP.filter((c) => pathOf(c.site) === file).map((c) => c.site)

  it('a gate dropped from a file that holds several is found, in every such file', () => {
    const multi = mapPaths.filter((p) => gateSitesOf(p).filter((s) => !ZERO_HIT_SITES.some((z) => z.site === s)).length >= 2)
    expect(multi.length).toBeGreaterThan(20)
    for (const file of multi) {
      for (const dropped of gateSitesOf(file).filter((s) => !ZERO_HIT_SITES.some((z) => z.site === s))) {
        const problems = accountGates(hitTexts, CHECK_MAP.filter((c) => c.site !== dropped), NOT_GATES, ZERO_HIT_SITES)
        expect(problems.join('\n'), `dropping ${dropped}`).toContain(file)
      }
    }
  })

  it('a second gate added to a mapped file is found, in every mapped file', () => {
    for (const file of mapPaths) {
      const grown = new Map(hitTexts)
      grown.set(file, [...(hitTexts.get(file) ?? []), 'if (!hasRole(user.roles, Role.Member)) throw error(403)'])
      expect(accountGates(grown, CHECK_MAP, NOT_GATES, ZERO_HIT_SITES).join('\n'), `a new gate in ${file}`).toContain(file)
    }
  })

  it('a named non-gate that is not in its file, or a no-hit site that is not mapped, is found', () => {
    expect(accountGates(hitTexts, CHECK_MAP, [...NOT_GATES, { file: NOT_GATES[0]!.file, line: 'hasRole(nobody)', reason: 'a made-up line' }], ZERO_HIT_SITES)).not.toEqual([])
    expect(accountGates(hitTexts, CHECK_MAP, NOT_GATES, [...ZERO_HIT_SITES, { site: 'gremion-ui/src/auth.ts#fn:nowhere:1', reason: 'not a site' }])).not.toEqual([])
    expect(accountGates(hitTexts, CHECK_MAP, NOT_GATES.slice(1), ZERO_HIT_SITES).join('\n')).toContain(NOT_GATES[0]!.file)
  })
})
