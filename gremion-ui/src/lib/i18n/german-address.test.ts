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
  // Vertical wording overrides (German) and the Keycloak login theme bundles (German default and _de).
  const verticalsDir = join(ROOT, 'verticals')
  if (existsSync(verticalsDir)) {
    for (const v of readdirSync(verticalsDir)) out.push(join(verticalsDir, v, 'wording.de.json'))
  }
  const kcDir = join(ROOT, 'docker/keycloak/themes/gremion/login/messages')
  out.push(join(kcDir, 'messages.properties'), join(kcDir, 'messages_de.properties'))
  return out.filter((f) => existsSync(f))
}

// Flat key -> text view of a catalogue: JSON (nested objects joined with dots) or Java .properties
// (key=value lines, # and ! comments skipped, a trailing backslash continues the value).
function catalogueEntries(file: string): Array<[string, string]> {
  const text = readFileSync(file, 'utf8')
  const out: Array<[string, string]> = []
  if (file.endsWith('.properties')) {
    let pendingKey: string | null = null
    for (const raw of text.split(/\r?\n/)) {
      if (pendingKey === null && /^\s*[#!]/.test(raw)) continue
      let line = raw
      let key: string | null = pendingKey
      if (key === null) {
        const m = /^\s*([^=:\s]+)\s*[=:]\s*(.*)$/.exec(raw)
        if (!m) continue
        key = m[1]!
        line = m[2]!
      }
      const continues = line.endsWith('\\')
      out.push([key, continues ? line.slice(0, -1) : line])
      pendingKey = continues ? key : null
    }
    return out
  }
  const walkJson = (node: unknown, path: string) => {
    if (typeof node === 'string') out.push([path, node])
    else if (node && typeof node === 'object') {
      for (const [k, v] of Object.entries(node)) walkJson(v, path ? `${path}.${k}` : k)
    }
  }
  walkJson(JSON.parse(text), '')
  return out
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
// code and is scanned. A comment opener inside a string literal ('/api/public/*/pdf') is text, not a comment:
// quotes are tracked so it does not swallow the lines that follow. ' and " end at the line end (an apostrophe
// in prose then only makes the rest of that line count as code, which errs towards scanning); a backtick
// string runs across lines.
function codeLines(text: string): Array<{ line: string; no: number }> {
  const out: Array<{ line: string; no: number }> = []
  let inBlock: '*/' | '-->' | null = null
  let quote: "'" | '"' | '`' | null = null
  text.split('\n').forEach((raw, i) => {
    if (quote === "'" || quote === '"') quote = null
    let code = ''
    let at = 0
    while (at < raw.length) {
      if (inBlock) {
        const end = raw.indexOf(inBlock, at)
        if (end === -1) break
        at = end + inBlock.length
        inBlock = null
        continue
      }
      const c = raw[at]!
      if (quote) {
        if (c === '\\' && quote !== '`') {
          code += raw.slice(at, at + 2)
          at += 2
          continue
        }
        if (c === quote) quote = null
        code += c
        at += 1
        continue
      }
      if (code.trim() === '' && raw.slice(at).trimStart().startsWith('//')) break
      if (raw.startsWith('/*', at)) {
        inBlock = '*/'
        at += 2
        continue
      }
      if (raw.startsWith('<!--', at)) {
        inBlock = '-->'
        at += 4
        continue
      }
      if (c === "'" || c === '"' || c === '`') quote = c
      code += c
      at += 1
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
      for (const [key, value] of catalogueEntries(file)) {
        if (!FORMAL.test(value)) continue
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
      for (const [key, value] of catalogueEntries(file)) {
        if (HALF_CONVERTED.test(value)) {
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

  test('a comment opener inside a string literal does not hide the lines after it', () => {
    const text = [
      "const route = '/api/public/protocols/*/pdf'",
      "const msg = 'Bitte melden Sie sich an.'",
      'const glob = "modules/*/src"',
      "const msg2 = 'Ihr Konto'",
      'const t = `',
      '/* not a comment',
      'Sie',
      '`',
      "const msg3 = 'Sie' /* c */",
      'const html = "<!-- x"',
      "const after = 'Ihnen'",
    ].join('\n')
    const lines = codeLines(text).map((l) => l.line)
    expect(lines).toContain("const msg = 'Bitte melden Sie sich an.'")
    expect(lines).toContain("const msg2 = 'Ihr Konto'")
    expect(lines).toContain('Sie')
    expect(lines).toContain("const msg3 = 'Sie' ")
    expect(lines).toContain("const after = 'Ihnen'")
    expect(lines.filter((l) => FORMAL.test(l)).length).toBe(5)
  })

  test('an escaped quote inside a string does not end it', () => {
    const lines = codeLines(["const a = 'it\\'s /* here'", "const b = 'Sie'"].join('\n')).map((l) => l.line)
    expect(lines).toEqual(["const a = 'it\\'s /* here'", "const b = 'Sie'"])
  })

  test('the catalogue reader reaches the Keycloak bundles and flattens nested JSON', () => {
    const files = catalogueFiles().map((f) => relative(ROOT, f).replaceAll('\\', '/'))
    expect(files).toContain('docker/keycloak/themes/gremion/login/messages/messages_de.properties')
    expect(files).toContain('verticals/stura/wording.de.json')
    const kc = catalogueEntries(join(ROOT, 'docker/keycloak/themes/gremion/login/messages/messages_de.properties'))
    expect(kc.length).toBeGreaterThan(10)
    expect(kc.map(([k]) => k)).toContain('gremionBackToPortal')
    expect(kc.every(([k]) => !k.startsWith('#'))).toBe(true)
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
