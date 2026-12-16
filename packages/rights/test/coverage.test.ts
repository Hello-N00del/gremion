import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ALLOWLIST } from '../src/allowlist.ts'
import { CHECK_MAP, GUEST_ONLY_SITES, TARGET_DEPENDENT_GATES } from '../src/check-map.ts'
import { rightDef } from '../src/catalogue.ts'
import { gateGroups, type LegacyGate } from '../src/legacy.ts'
import { NOT_SOURCE, ROOT, allowed, hitsOf, pathOf, scan, stripComments } from './scan.ts'


describe('check map coverage', () => {
  const { files, hitFiles } = scan()
  const mapPaths = new Set(CHECK_MAP.map((c) => pathOf(c.site)))

  // A line comment that mentions a path glob must not open a block comment and blank the code up to the next `*/`.
  it('the comment stripper keeps code after a line comment that contains a slash-star, and respects strings', () => {
    const src = [
      '// matching the sibling /api/calendar/* read endpoints',
      'if (!hasRole(user.roles, Role.CouncilAdmin)) return forbidden()',
      '/** a block comment',
      ' * that ends here */',
      "const url = 'http://example.org/*'",
      'if (roles.includes(Role.Guest)) return',
      "const s = '// not a comment'; hasAny(user.roles, [Role.Member])",
      '/* hasRole(hidden) */ const x = 1 // roles.includes(hidden)',
    ].join('\n')
    expect(hitsOf(src)).toEqual([2, 6, 7])
  })

  it('scans a plausible number of source files (a blind scan proves nothing)', () => {
    expect(files.length).toBeGreaterThan(500)
    expect(hitFiles.size).toBeGreaterThan(100)
    // the setup seed route is a route, not seed data: it must be scanned
    expect(files).toContain('gremion-ui/src/routes/api/setup/seed/+server.ts')
    // a module-owned route is scanned from the module source
    expect(files).toContain('modules/votes/app/routes/votes/+page.server.ts')
  })

  it('every file that decides by a role or group name is in the check map or the allow-list', () => {
    const missing = [...hitFiles.keys()].filter((f) => !mapPaths.has(f) && !allowed(f))
    expect(missing, `files with a role or group decision that are neither in CHECK_MAP nor ALLOWLIST:\n${missing.join('\n')}`).toEqual([])
  })

  it('every CHECK_MAP path exists', () => {
    const gone = [...mapPaths].filter((p) => !existsSync(join(ROOT, p)))
    expect(gone).toEqual([])
  })

  it('every ALLOWLIST entry names an existing file or directory and carries a reason', () => {
    for (const a of ALLOWLIST) {
      expect(a.reason.trim().length, a.file).toBeGreaterThan(10)
      const target = a.file.endsWith('/**') ? a.file.slice(0, -3) : a.file
      expect(existsSync(join(ROOT, target)), a.file).toBe(true)
    }
  })

  // An entry that no scan hit needs no exemption: it would only outlive its reason and silently exempt a decision added to that file later.
  it('every ALLOWLIST entry still exempts something: its file has a role or group hit, a directory entry covers at least one', () => {
    const dead = ALLOWLIST.filter((a) => (a.file.endsWith('/**') ? ![...hitFiles.keys()].some((f) => f.startsWith(a.file.slice(0, -2))) : !hitFiles.has(a.file))).map((a) => a.file)
    expect(dead, 'allow-list entries that no scan hit (remove them)').toEqual([])
  })

  // An exempt file may hold role and group names that are no decisions today; the count of its scan hit lines is pinned, so a
  // decision added to it later fails here and has to be read, mapped or listed with its reason.
  it('every ALLOWLIST entry pins the number of scan hit lines it exempts', () => {
    const wrong: string[] = []
    for (const a of ALLOWLIST) {
      const hits = [...hitFiles.entries()].filter(([f]) => (a.file.endsWith('/**') ? f.startsWith(a.file.slice(0, -2)) : f === a.file)).reduce((n, [, h]) => n + h.length, 0)
      if (a.hits !== hits) wrong.push(`${a.file}: pinned ${String(a.hits)}, the scan finds ${hits}`)
    }
    expect(wrong, 'allow-list entries whose hit count changed: read the new hit lines, then update the pin').toEqual([])
  })

  // An allow-listed file that holds a REAL refusal is not a non-decision: it is a decision whose mapping belongs to a later unit.
  // They are the exact list below; every other entry holds vocabulary, labels, defaults, validation or evaluators of declarations.
  it('the allow-list holds exactly these deferred decisions, each naming the unit that converts it', () => {
    const deferred = ALLOWLIST.filter((a) => a.deferred !== undefined).map((a) => `${a.file} -> ${a.deferred}`)
    expect(deferred).toEqual([
      'gremion-ui/src/hooks.server.ts -> U5 (the page guard: canAccess over the declared pages, each of which is a #page site)',
      'gremion-ui/src/lib/server/tenant/provisioner/request-verify.ts -> none named in the plan (the token side of the council switch, decided at council-verify.ts, and the platform operator role): the owner is to be named at G1',
      'modules/finance/src/store/index.ts -> U16 (the finance bridge: the per-stage group eligibility of a signature stage)',
    ])
  })

  it('no file is both mapped and allow-listed', () => {
    expect([...mapPaths].filter((p) => allowed(p))).toEqual([])
  })

  it('the allow-list never hides a file under the rights package', () => {
    for (const a of ALLOWLIST) expect(a.file.startsWith('packages/rights'), a.file).toBe(false)
  })

  it('site ids are unique and follow <path>#<kind>:<function>:<n> (or #page:<key>, #nav:<item>)', () => {
    const seen = new Set<string>()
    for (const c of CHECK_MAP) {
      expect(seen.has(c.site), `duplicate ${c.site}`).toBe(false)
      seen.add(c.site)
      expect(c.site, c.site).toMatch(/^[^#]+#((GET|POST|PUT|PATCH|DELETE|load|layout|action|fn|script):[A-Za-z_$][\w$]*:[1-9]\d*|page:[\w-]+|nav:\/[\w/-]*)$/)
    }
  })

  it('ordinals count the gates of one function from 1 without gaps', () => {
    const byFn = new Map<string, number[]>()
    for (const c of CHECK_MAP) {
      const m = /^(.*):(\d+)$/.exec(c.site)
      if (!m || /#(page|nav):/.test(c.site)) continue
      const list = byFn.get(m[1]!) ?? []
      list.push(Number(m[2]))
      byFn.set(m[1]!, list)
    }
    for (const [fn, ns] of byFn) expect(ns.slice().sort((a, b) => a - b), fn).toEqual(ns.map((_, i) => i + 1))
  })

  it('the function named in a site id occurs in its file', () => {
    const missing: string[] = []
    for (const c of CHECK_MAP) {
      const m = /#(?:GET|POST|PUT|PATCH|DELETE|layout|action|fn|script):([^:]+):(\d+)$/.exec(c.site)
      if (!m) continue
      const text = readFileSync(join(ROOT, pathOf(c.site)), 'utf8')
      if (!text.includes(m[1]!)) missing.push(`${c.site}: ${m[1]} not in the file`)
    }
    expect(missing).toEqual([])
  })

  it('every site names a catalogue right, and a customer-scope site does not name a statute-bound right', () => {
    for (const c of CHECK_MAP) {
      const def = rightDef(c.right)
      expect(def, `${c.site}: unknown right ${c.right}`).toBeDefined()
      expect(['unit', 'customer'], c.site).toContain(c.scope)
      expect(def?.statuteBound, `${c.site}: statute-bound right in a check site`).toBe(false)
      expect(c.module.length, c.site).toBeGreaterThan(0)
    }
  })

  it('the legacy group lists only name groups the product knows', () => {
    const known = new Set(['admin', 'it-admin', 'ref-finanzen', 'ref-finanzen-kv', 'ref-finanzen-hv'])
    for (const c of CHECK_MAP) for (const g of gateGroups(c.legacy)) expect(known.has(g), `${c.site}: group ${g}`).toBe(true)
  })

  // -------------------------------------------------------------------------------------------------------------
  // Declarations are not comparisons, so no scan finds them: pages and nav items are read from the manifests.
  // -------------------------------------------------------------------------------------------------------------

  const ROLE_OF: Record<string, string> = { Guest: 'guest', Member: 'member', Finance: 'finance', CouncilAdmin: 'council-admin', Vorstand: 'vorstand', ITAdmin: 'it-admin', Auditor: 'auditor' }
  const gateRole = (g: LegacyGate): string | null => (g.kind === 'role' ? g.role : null)

  function manifestFiles(): string[] {
    const out = ['gremion-ui/src/lib/modules/manifests/core.ts', 'gremion-ui/src/lib/modules/manifests/governance.ts']
    for (const m of readdirSync(join(ROOT, 'modules'))) {
      const dir = `modules/${m}/app/lib/modules/manifests`
      if (!existsSync(join(ROOT, dir))) continue
      for (const f of readdirSync(join(ROOT, dir)).sort()) if (f.endsWith('.ts') && !NOT_SOURCE.test(f)) out.push(`${dir}/${f}`)
    }
    return out.filter((f) => existsSync(join(ROOT, f)))
  }

  it('every manifest page has a #page entry with the same minimum role, and no #page entry is stale', () => {
    const declared = new Map<string, string>()
    for (const f of manifestFiles()) {
      const src = stripComments(readFileSync(join(ROOT, f), 'utf8'))
      for (const m of src.matchAll(/segment:\s*'([^']+)'\s*,\s*minRole:\s*Role\.(\w+)/g)) declared.set(`${f}#page:${m[1]}`, ROLE_OF[m[2]!]!)
    }
    expect(declared.size).toBeGreaterThanOrEqual(18)
    const mapped = new Map(CHECK_MAP.filter((c) => c.site.includes('#page:')).map((c) => [c.site, gateRole(c.legacy)]))
    expect([...declared.keys()].filter((k) => !mapped.has(k))).toEqual([])
    expect([...mapped.keys()].filter((k) => !declared.has(k))).toEqual([])
    for (const [k, role] of declared) expect(mapped.get(k), k).toBe(role)
  })

  it('every nav item with a role has a #nav entry with the same role, and no #nav entry is stale', () => {
    const files = ['gremion-ui/src/lib/components/layout/nav-schema.ts', ...manifestFiles().filter((f) => f.startsWith('modules/'))]
    const declared = new Map<string, string>()
    for (const f of files) {
      const src = stripComments(readFileSync(join(ROOT, f), 'utf8'))
      for (const m of src.matchAll(/kind:\s*'item'\s*,\s*href:\s*'([^']+)'[^\n]*?\brole:\s*Role\.(\w+)/g)) declared.set(`${f}#nav:${m[1]}`, ROLE_OF[m[2]!]!)
    }
    expect(declared.size).toBeGreaterThanOrEqual(14)
    const mapped = new Map(CHECK_MAP.filter((c) => c.site.includes('#nav:')).map((c) => [c.site, gateRole(c.legacy)]))
    expect([...declared.keys()].filter((k) => !mapped.has(k))).toEqual([])
    expect([...mapped.keys()].filter((k) => !declared.has(k))).toEqual([])
    for (const [k, role] of declared) expect(mapped.get(k), k).toBe(role)
  })

  it('the guest-only sites are listed, mapped and really test for the guest-only shape', () => {
    expect(GUEST_ONLY_SITES.length).toBeGreaterThanOrEqual(4)
    const ids = new Set(CHECK_MAP.map((c) => c.site))
    for (const s of GUEST_ONLY_SITES) {
      expect(ids.has(s), s).toBe(true)
      const src = stripComments(readFileSync(join(ROOT, pathOf(s)), 'utf8'))
      expect(/roles\??\.length\s*===\s*1\s*&&\s*([\w.?]+\.)?roles\[0\]\s*===\s*Role\.Guest/.test(src), s).toBe(true)
    }
    // and no unlisted file contains the guest-only shape (the scan would otherwise hide a new one inside a mapped file)
    const shape = /roles\??\.length\s*===\s*1\s*&&\s*([\w.?]+\.)?roles\[0\]\s*===\s*Role\.Guest/
    const listed = new Set(GUEST_ONLY_SITES.map(pathOf))
    const unlisted = [...hitFiles.keys()].filter((f) => shape.test(stripComments(readFileSync(join(ROOT, f), 'utf8'))) && !listed.has(f))
    expect(unlisted, 'files with the guest-only shape that GUEST_ONLY_SITES does not list').toEqual([])
  })

  // A gate that compares the caller with the TARGET (the caller must hold every ranked role the target holds) is not a right of
  // the caller alone: converting such a handler to a right check would drop the comparison and let a lower admin act on a higher one.
  it('the target-dependent gates are listed, mapped, still in their file, and no unlisted file has the shape', () => {
    expect(TARGET_DEPENDENT_GATES.length).toBeGreaterThanOrEqual(1)
    const ids = new Set(CHECK_MAP.map((c) => c.site))
    for (const g of TARGET_DEPENDENT_GATES) {
      expect(ids.has(g.site), `${g.site} is not a mapped site`).toBe(true)
      expect(g.reason.length, g.site).toBeGreaterThan(20)
      const src = stripComments(readFileSync(join(ROOT, pathOf(g.site)), 'utf8'))
      expect(new RegExp(g.pattern).test(src), `${g.site}: the rank comparison /${g.pattern}/ is no longer in the file; convert the handler only with a replacement rule`).toBe(true)
    }
    const shape = /\bhasRole\(\s*[\w.?]+\s*,\s*[a-z]\w*\.name\b/
    const listed = new Set(TARGET_DEPENDENT_GATES.map((g) => pathOf(g.site)))
    const unlisted = [...hitFiles.keys()].filter((f) => shape.test(stripComments(readFileSync(join(ROOT, f), 'utf8'))) && !listed.has(f))
    expect(unlisted, 'files that compare the caller with a target role and are not in TARGET_DEPENDENT_GATES').toEqual([])
  })
})
