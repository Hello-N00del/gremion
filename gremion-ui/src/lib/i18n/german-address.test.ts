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

// Code text of a file, line by line, without comments. Block comments (/* ... */, <!-- ... -->) are tracked
// across lines, so a continuation line is skipped because it sits inside a comment, not because it starts
// with "*" or "#": a template-literal line that starts with "*" or "#" (markdown in a generated text) is
// code and is scanned.
function codeLines(text: string): Array<{ line: string; no: number }> {
  const out: Array<{ line: string; no: number }> = []
  let inBlock: '*/' | '-->' | null = null
  text.split('\n').forEach((raw, i) => {
    let rest = raw
    let code = ''
    while (rest.length > 0) {
      if (inBlock) {
        const end = rest.indexOf(inBlock)
        if (end === -1) {
          rest = ''
        } else {
          rest = rest.slice(end + inBlock.length)
          inBlock = null
        }
        continue
      }
      if (code.trim() === '' && rest.trimStart().startsWith('//')) {
        rest = ''
        continue
      }
      const open = /\/\*|<!--/.exec(rest)
      if (!open) {
        code += rest
        rest = ''
        continue
      }
      code += rest.slice(0, open.index)
      inBlock = open[0] === '/*' ? '*/' : '-->'
      rest = rest.slice(open.index + open[0].length)
    }
    if (code.trim() !== '') out.push({ line: code, no: i + 1 })
  })
  return out
}

// "du" with a plural verb in the same clause ("sobald du Mitglied eines Gremiums sind"): a half-converted
// Sie sentence. A Sie-to-du conversion leaves the verb behind when the subject is not adjacent.
const HALF_CONVERTED = /\b[Dd]u\b[^.;:!?\n]{0,60}\b(sind|seid|werdet|habt)\b/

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
      for (const { line, no } of codeLines(readFileSync(file, 'utf8'))) {
        if (!FORMAL.test(line)) continue
        if (ALLOWED_SOURCE.some((a) => rel.endsWith(a.file) && line.includes(a.includes))) continue
        offenders.push(`${rel}:${no}: ${line.trim()}`)
      }
    }
    expect(offenders).toEqual([])
  })

  test('no du sentence keeps a plural verb from the formal original', () => {
    const offenders: string[] = []
    for (const file of catalogueFiles()) {
      const catalogue = JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>
      for (const [key, value] of Object.entries(catalogue)) {
        if (typeof value === 'string' && HALF_CONVERTED.test(value)) {
          offenders.push(`${relative(ROOT, file).replaceAll('\\', '/')} ${key}: ${value}`)
        }
      }
    }
    for (const file of sourceFiles()) {
      const rel = relative(ROOT, file).replaceAll('\\', '/')
      for (const { line, no } of codeLines(readFileSync(file, 'utf8'))) {
        if (HALF_CONVERTED.test(line)) offenders.push(`${rel}:${no}: ${line.trim()}`)
      }
    }
    expect(offenders).toEqual([])
  })

  test('the comment stripper drops comment text and keeps template-literal lines that start with * or #', () => {
    const text = ['/* Sie sind', ' * Ihnen', ' */', '// Sie', 'const a = `', '* Sie', '# Ihr', '`', '<!-- Sie --> Ihr'].join('\n')
    expect(codeLines(text).map((l) => l.line.trim())).toEqual(['const a = `', '* Sie', '# Ihr', '`', 'Ihr'])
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
      const hit = existsSync(file) && codeLines(readFileSync(file, 'utf8')).some((l) => l.line.includes(a.includes) && FORMAL.test(l.line))
      if (!hit) stale.push(`${a.file} :: ${a.includes}`)
    }
    expect(stale).toEqual([])
  })
})
