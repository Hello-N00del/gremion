// Operator decision 2026-12-03: the interface addresses people with "du" everywhere.
// A formal Sie/Ihr option per user or customer may come later, but it will be an
// explicit alternative, not the default text. This guard keeps a formal address
// form from creeping back into the German catalogues and into hard-coded German
// strings in the apps.
//
// Falsifiable: put "Bitte melden Sie sich an." into de.json (or into a .svelte
// file) and the matching test goes RED with the key or file:line in the message.
//
// Not covered on purpose: legal texts (Impressum, Datenschutz, Nutzungsbedingungen,
// contract texts under legal/ and the legal-host templates). Agents do not reword
// legal texts; the operator does.
import { describe, expect, test } from 'vitest'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const ROOT = join(__dirname, '..', '..', '..', '..')

// Address forms. "Sie" is also the German word for she/they, so the cases where it
// does not address the reader are listed explicitly below, never matched by a loose
// pattern.
const FORMAL = /\b(Sie|Ihnen|Ihr|Ihre|Ihren|Ihrem|Ihrer|Ihres)\b/

// Catalogue keys that are formal on purpose or where "Sie" means they/it.
const ALLOWED_KEYS = new Set<string>([
  // The formal variant of the elections notice, kept for the later Sie option.
  'elections.notice.followUpSie',
  // "Sie sind schreibgeschuetzt": Sie = the retained copies.
  'settings.modules.karenz.retained.intro',
])

// Source lines (file suffix + a distinctive substring) where "Sie" is a pronoun for
// a thing, or that are the formal variant kept for the later option.
const ALLOWED_SOURCE: ReadonlyArray<{ file: string; includes: string }> = [
  { file: 'modules/elections/src/notice/notice.ts', includes: 'Schalten Sie es nur ein' },
  { file: 'modules/votes/app/lib/components/ballot/BallotConfirmation.svelte', includes: 'Sie ist durch ElGamal' },
  { file: 'gremion-ui/src/lib/retention-tiers.ts', includes: 'Sie wird von keinem Zeitgeber' },
  // Generated Loeschkonzept document: a compliance document, owned by the operator
  // like the legal texts.
  { file: 'gremion-ui/src/lib/server/loeschkonzept.ts', includes: 'wenden Sie sich an' },
]

function walk(dir: string, accept: (name: string) => boolean, out: string[] = []): string[] {
  if (!existsSync(dir)) return out
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'paraglide' || entry === '.svelte-kit' || entry === 'dist') continue
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) walk(full, accept, out)
    else if (accept(entry)) out.push(full)
  }
  return out
}

function catalogueFiles(): string[] {
  const out = [join(ROOT, 'gremion-ui/src/lib/i18n/messages/de.json'), join(ROOT, 'gremion-public/src/lib/i18n/messages/de.json')]
  // Every module may ship its own German catalogue under app/ or src/.
  const modulesDir = join(ROOT, 'modules')
  for (const mod of readdirSync(modulesDir)) {
    const base = join(modulesDir, mod)
    if (!statSync(base).isDirectory()) continue
    out.push(...walk(base, (n) => n === 'de.json'))
  }
  return out.filter((f) => existsSync(f))
}

function sourceFiles(): string[] {
  const roots = [join(ROOT, 'gremion-ui/src'), join(ROOT, 'gremion-public/src'), join(ROOT, 'apps/control-panel')]
  const modulesDir = join(ROOT, 'modules')
  for (const mod of readdirSync(modulesDir)) {
    roots.push(join(modulesDir, mod, 'app'), join(modulesDir, mod, 'src'))
  }
  const isSource = (n: string) =>
    /\.(svelte|ts|js|mjs)$/.test(n) && !/\.(test|spec)\.[a-z]+$/.test(n) && !n.endsWith('.d.ts')
  // The module overlay copies modules/*/app into gremion-ui/src (generated, git-ignored). The module
  // sources are scanned directly, so the copies are skipped: their paths differ from the sources'
  // and would defeat the path-based allow-list.
  const overlay = new Set<string>()
  const manifest = join(ROOT, 'gremion-ui/.module-overlay.json')
  if (existsSync(manifest)) {
    const parsed = JSON.parse(readFileSync(manifest, 'utf8')) as { files?: string[] }
    for (const f of parsed.files ?? []) overlay.add(join(ROOT, 'gremion-ui', f))
  }
  return roots.flatMap((r) => walk(r, isSource)).filter((f) => !overlay.has(f))
}

function isCommentLine(line: string): boolean {
  const t = line.trim()
  return t.startsWith('//') || t.startsWith('*') || t.startsWith('/*') || t.startsWith('<!--') || t.startsWith('#')
}

describe('German address is du (operator decision 2026-12-03)', () => {
  test('the scan reaches the catalogues (a guard that scans nothing passes)', () => {
    const files = catalogueFiles().map((f) => relative(ROOT, f).replaceAll('\\', '/'))
    expect(files).toContain('gremion-ui/src/lib/i18n/messages/de.json')
    expect(sourceFiles().length).toBeGreaterThan(200)
  })

  test('no German catalogue value uses a formal address form', () => {
    const offenders: string[] = []
    for (const file of catalogueFiles()) {
      const catalogue = JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>
      for (const [key, value] of Object.entries(catalogue)) {
        if (typeof value !== 'string' || !FORMAL.test(value)) continue
        if (ALLOWED_KEYS.has(key)) continue
        offenders.push(`${relative(ROOT, file).replaceAll('\\', '/')} ${key}: ${value}`)
      }
    }
    expect(offenders).toEqual([])
  })

  test('the allow-listed catalogue keys still exist and still need their entry', () => {
    const de = JSON.parse(readFileSync(join(ROOT, 'gremion-ui/src/lib/i18n/messages/de.json'), 'utf8')) as Record<string, string>
    for (const key of ALLOWED_KEYS) {
      expect(de[key], `stale allow-list key ${key}`).toBeDefined()
      expect(FORMAL.test(de[key]!), `allow-list key ${key} no longer contains a formal form`).toBe(true)
    }
  })

  test('no hard-coded German string in the apps uses a formal address form', () => {
    const offenders: string[] = []
    for (const file of sourceFiles()) {
      const rel = relative(ROOT, file).replaceAll('\\', '/')
      const lines = readFileSync(file, 'utf8').split('\n')
      lines.forEach((line, i) => {
        if (!FORMAL.test(line) || isCommentLine(line)) return
        if (ALLOWED_SOURCE.some((a) => rel.endsWith(a.file) && line.includes(a.includes))) return
        offenders.push(`${rel}:${i + 1}: ${line.trim()}`)
      })
    }
    expect(offenders).toEqual([])
  })

  // A German quotation opens with U+201E and closes with U+201C. A dialog that quoted a name
  // with a German opening quote and a straight or English closing quote read as a typo.
  test('German opening quotes are closed by the matching German closing quote', () => {
    const mismatched = /„[^“\n"”]+["”]/
    const offenders: string[] = []
    for (const file of sourceFiles()) {
      const rel = relative(ROOT, file).replaceAll('\\', '/')
      readFileSync(file, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          if (mismatched.test(line)) offenders.push(`${rel}:${i + 1}: ${line.trim()}`)
        })
    }
    expect(offenders).toEqual([])
  })

  test('every source allow-list entry still matches a line', () => {
    const stale: string[] = []
    for (const a of ALLOWED_SOURCE) {
      const file = join(ROOT, a.file)
      const hit = existsSync(file) && readFileSync(file, 'utf8').split('\n').some((l) => l.includes(a.includes) && FORMAL.test(l))
      if (!hit) stale.push(`${a.file} :: ${a.includes}`)
    }
    expect(stale).toEqual([])
  })
})
