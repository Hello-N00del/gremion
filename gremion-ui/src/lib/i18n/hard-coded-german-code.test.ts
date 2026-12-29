// fu22-english-complete: the second half of the ratchet. content-locale.test.ts counts the German a page's MARKUP
// still holds; this counts the German the CODE still holds: the string literals of every component's <script>
// and of every .ts file (view-model tables, load functions, API routes, error classes, services).
//
// A literal counts when isGermanLiteral() reads it as German (german-literal.testkit.ts): a German letter, a German
// function or content word in a sentence, a German-only word, or a word the German catalogue uses and the English
// one never does (the catalogue is the word list, so a message nobody listed is still found).
// What it cannot see: a lone lowercase code ('aktiv', 'leer') and a German sentence made only of words English also has. Comparison operands (x === 'Erledigt'), switch cases,
// object keys, import paths, type literals and the arguments of console/logger calls are not text a person reads
// and are not counted. The count per file may only SHRINK (hard-coded-german-code.baseline.json): a new German
// literal in code fails the guard, and so does a baseline entry higher than what the file now holds, so the file is
// the honest list of what is left. What is left, by kind (the unit's report names the files):
//   - German source data that is translated where it is shown: the navigation tree and manifests (nav-localize), the
//     breadcrumb folder names (crumbs.<segment> in the catalogue), the default vocabulary of the organisation schema (the
//     kind word of a seeded kind is read in the request language on the committees page; a child term is the organisation's
//     own, editable word and is shown as stored);
//   - seed and demo data, and the default names of rows a person creates (stack names, room names, generated titles);
//   - text that reaches a log or an operator and no council member: error classes the routes translate themselves,
//     the SMTP target hints (they name environment variables), the elections clients (the module is held off),
//     the erasure and promote API validation texts (no page calls them);
//   - text stored by a background pass with no request language, shown with a lang mark: the module-switch outcomes;
//   - the German half of a table that holds both languages (the waiting page);
//   - content addressed to recipients in the organisation's language: the newsletter footer, the Instagram caption;
//   - the module availability notices, a byte-identical copy shared with the operator panel (German-only);
//   - documents that are German by design (legal texts, print views) and the disabled vault module.
//
// GREMION_WRITE_I18N_BASELINE=1 rewrites the baseline from the scan (review the diff).
import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import ts from 'typescript'
import { parse } from 'svelte/compiler'
import baseline from './hard-coded-german-code.baseline.json'
import { isGermanLiteral } from './german-literal.testkit'

const REPO = join(__dirname, '..', '..', '..', '..')
const UI_SRC = join(REPO, 'gremion-ui', 'src')
const MODULES = join(REPO, 'modules')

type AstNode = { type?: string; [key: string]: unknown }

const COMPARISON = new Set(['===', '!==', '==', '!=', '<', '>', '<=', '>=', 'in', 'instanceof'])
/** Calls whose arguments reach a log, not a person. */
const LOG_CALLEE = /^(console\.\w+|tlog\b.*|logger\.\w+|log\.(info|warn|error|debug))$/

/** The German literals of an ESTree program (a component's <script>). */
export function estreeGermanLiterals(node: unknown, out: string[] = []): string[] {
  if (Array.isArray(node)) {
    for (const n of node) estreeGermanLiterals(n, out)
    return out
  }
  if (!node || typeof node !== 'object') return out
  const n = node as AstNode
  switch (n.type) {
    case 'ImportDeclaration':
    case 'ExportAllDeclaration':
    case 'TSLiteralType':
    case 'TSTypeAnnotation':
    case 'TSTypeAliasDeclaration':
    case 'TSInterfaceDeclaration':
      return out
    case 'BinaryExpression':
      if (typeof n.operator === 'string' && COMPARISON.has(n.operator)) return out
      break
    case 'SwitchCase':
      estreeGermanLiterals(n.consequent, out)
      return out
    case 'CallExpression': {
      const callee = n.callee as AstNode
      const nameOf = (node: unknown): string => (typeof (node as AstNode | undefined)?.name === 'string' ? ((node as AstNode).name as string) : '')
      const name = callee.type === 'MemberExpression' ? `${nameOf(callee.object)}.${nameOf(callee.property)}` : nameOf(callee)
      if (LOG_CALLEE.test(name)) return out
      break
    }
    case 'Literal':
      if (typeof n.value === 'string' && isGermanLiteral(n.value)) out.push(n.value.trim().slice(0, 100))
      return out
    case 'TemplateLiteral':
      for (const q of n.quasis as Array<{ value: { cooked?: string | null } }>) {
        const text = q.value.cooked ?? ''
        if (isGermanLiteral(text)) out.push(text.trim().slice(0, 100))
      }
      for (const e of n.expressions as unknown[]) estreeGermanLiterals(e, out)
      return out
    case 'Property':
      // `{ 'Key': value }`: the key is not text; the value may be.
      if (n.computed) estreeGermanLiterals(n.key, out)
      estreeGermanLiterals(n.value, out)
      return out
    case 'MemberExpression':
      estreeGermanLiterals(n.object, out)
      if (n.computed) estreeGermanLiterals(n.property, out)
      return out
    default:
      break
  }
  for (const key of Object.keys(n)) if (key !== 'loc' && key !== 'start' && key !== 'end') estreeGermanLiterals(n[key], out)
  return out
}

/** The German literals of a .svelte file's <script> blocks. */
export function svelteScriptGermanLiterals(source: string): string[] {
  const ast = parse(source, { modern: true }) as unknown as { instance?: { content: unknown }; module?: { content: unknown } }
  return [...estreeGermanLiterals(ast.instance?.content), ...estreeGermanLiterals(ast.module?.content)]
}

/** The German literals of a TypeScript file. */
export function tsGermanLiterals(source: string, fileName = 'x.ts'): string[] {
  const out: string[] = []
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const add = (text: string) => {
    if (isGermanLiteral(text)) out.push(text.trim().slice(0, 100))
  }
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isLiteralTypeNode(node)) return
    if (ts.isTypeAliasDeclaration(node) || ts.isInterfaceDeclaration(node)) return
    if (ts.isCallExpression(node) && LOG_CALLEE.test(node.expression.getText(sf))) return
    if (ts.isBinaryExpression(node) && COMPARISON.has(node.operatorToken.getText(sf))) return
    if (ts.isCaseClause(node)) {
      node.statements.forEach(visit)
      return
    }
    if (ts.isPropertyAssignment(node) || ts.isPropertySignature(node)) {
      // the key is not text
      if (ts.isComputedPropertyName(node.name)) visit(node.name)
      if (ts.isPropertyAssignment(node)) visit(node.initializer)
      return
    }
    if (ts.isElementAccessExpression(node)) {
      visit(node.expression)
      return
    }
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) add(node.text)
    else if (ts.isTemplateExpression(node)) {
      add(node.head.text)
      for (const span of node.templateSpans) {
        add(span.literal.text)
        visit(span.expression)
      }
      return
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return out
}

function filesUnder(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'paraglide') continue
    const path = join(dir, name)
    if (statSync(path).isDirectory()) filesUnder(path, out)
    else out.push(path)
  }
  return out
}

const EXCLUDED = /(\.(test|spec|testkit|d|generated)\.ts$)|([\\/](fixtures|testing|__tests__|test|i18n)[\\/])/

/** Every source file of the product: the kernel UI and the modules' app halves (the overlay copies are the same files). */
function sources(): Array<{ key: string; path: string }> {
  const moduleApps = readdirSync(MODULES)
    .map((id) => join(MODULES, id, 'app'))
    .filter((dir) => existsSync(dir))
  const files: Array<{ key: string; path: string }> = []
  for (const app of moduleApps) {
    for (const path of filesUnder(app)) files.push({ key: relative(REPO, path).split(sep).join('/'), path })
  }
  for (const path of filesUnder(UI_SRC)) {
    const rel = relative(UI_SRC, path)
    // gremion-ui/src carries a copy of each module file (interim-module-overlay.mjs): the module's file is the source.
    if (moduleApps.some((app) => existsSync(join(app, rel)))) continue
    files.push({ key: relative(REPO, path).split(sep).join('/'), path })
  }
  return files.filter((f) => /\.(ts|svelte)$/.test(f.path) && !EXCLUDED.test(f.path.split(sep).join('/')))
}

function scan(): Record<string, string[]> {
  const found: Record<string, string[]> = {}
  for (const { key, path } of sources()) {
    const text = readFileSync(path, 'utf8')
    let literals: string[]
    try {
      literals = path.endsWith('.svelte') ? svelteScriptGermanLiterals(text) : tsGermanLiterals(text, path)
    } catch (err) {
      throw new Error(`${key}: ${err instanceof Error ? err.message : 'the file could not be parsed'}`)
    }
    if (literals.length > 0) found[key] = literals
  }
  return found
}

describe('the proof itself', () => {
  it('finds German in a ts file: messages, tables, templates; not keys, comparisons, types, logs or identifiers', () => {
    expect(tsGermanLiterals("export const msg = 'Der Ordner wurde nicht gefunden.'")).toEqual(['Der Ordner wurde nicht gefunden.'])
    expect(tsGermanLiterals("const LABELS = { draft: 'Entwurf', 'Gelöscht': 1 }")).toEqual(['Entwurf'])
    expect(tsGermanLiterals('const m = `Backup fehlgeschlagen (Exit ${code}).`')).toEqual(['Backup fehlgeschlagen (Exit'])
    expect(tsGermanLiterals("if (status === 'Erledigt') run()")).toEqual([])
    expect(tsGermanLiterals("type S = 'Entwurf' | 'Eingereicht'")).toEqual([])
    expect(tsGermanLiterals("console.error('[x] Das ist nicht gelungen:', err)")).toEqual([])
    expect(tsGermanLiterals("const a = row['Größe']; import x from './über'")).toEqual([])
    expect(tsGermanLiterals("const a = 'text-ink-muted'; const b = 'GET'; const c = '/api/files'; const d = 'Save the file'")).toEqual([])
  })

  // The words a count noun, a fallback name, a view switch or a button label is made of (review round 2).
  it('finds a count noun, a fallback name, a day word and a button label', () => {
    expect(tsGermanLiterals("const l = (n: number) => `${n} ${n === 1 ? 'Stimme' : 'Stimmen'}`")).toEqual(['Stimme', 'Stimmen'])
    expect(tsGermanLiterals("const name = user?.name ?? 'Unbekannt'")).toEqual(['Unbekannt'])
    expect(tsGermanLiterals("const label = key === todayKey ? `Heute · ${date}` : date")).toEqual(['Heute ·'])
    expect(tsGermanLiterals("makeBtn('✕ Beenden', '#ef4444')")).toEqual(['✕ Beenden'])
    expect(tsGermanLiterals("const views = [{ key: 'month', label: 'Monat' }, { key: 'week', label: 'Woche' }]")).toEqual(['Monat', 'Woche'])
  })

  // fu22 review round 3: a lone lowercase word is German when it is a status word, not only when it is an identifier-shaped one.
  it('finds a lone lowercase status word, keeps identifiers and English words out', () => {
    expect(tsGermanLiterals("const L = { present: 'anwesend', absent: 'abwesend', excused: 'entschuldigt' }")).toEqual(['anwesend', 'abwesend', 'entschuldigt'])
    expect(tsGermanLiterals("const L = { open: 'offen', upheld: 'stattgegeben', dismissed: 'abgewiesen' }")).toEqual(['offen', 'stattgegeben', 'abgewiesen'])
    expect(tsGermanLiterals("const sourceLabel = (s: string) => (s === 'manual' ? 'manuell' : s)")).toEqual(['manuell'])
    expect(tsGermanLiterals("const a = 'open'; const b = 'text-ink-muted'; const c = 'draft'; const d = 'manual'; const e = 'a_b'")).toEqual([])
  })

  // fu22 review round 4: a message whose words are on no hand-kept list is still German when the German catalogue uses the
  // words and the English one never does. Words English text and code share stay out.
  it('finds a message by the words of the German catalogue, keeps English and identifiers out', () => {
    expect(tsGermanLiterals("throw error(400, 'Unbekannter Export')")).toEqual(['Unbekannter Export'])
    expect(tsGermanLiterals('throw error(400, `Unbekannte Abstimmungsregel (erlaubt: ${ids})`)')).toEqual(['Unbekannte Abstimmungsregel (erlaubt:'])
    expect(tsGermanLiterals("const m = 'Akklamation erfordert declared_result'")).toEqual(['Akklamation erfordert declared_result'])
    expect(tsGermanLiterals("const a = 'Unknown export'; const b = 'Module data'; const c = 'detail-panel'; const d = 'Detail'")).toEqual([])
  })

  it('finds German in a component script, not in markup (that is the page-tree ratchet)', () => {
    expect(svelteScriptGermanLiterals(`<script lang="ts">let e = 'Verbindungsfehler.'</script><p>Hallo</p>`)).toEqual(['Verbindungsfehler.'])
    expect(svelteScriptGermanLiterals(`<script lang="ts">const STEPS = ['Grunddaten', $t('a.b')]; if (x === 'Alle') {}</script>`)).toEqual(['Grunddaten'])
    expect(svelteScriptGermanLiterals(`<script lang="ts">const t = a ? 'Nichts zu ändern' : ''</script>`)).toEqual(['Nichts zu ändern'])
  })
})

// A date, time or amount formatted with a literal 'de-DE' prints German weekday and month names (and a German
// decimal comma) to an English person: the Intl tag is the person's (currentIntlTag() in $lib/i18n/format).
describe('no product source formats with a literal German Intl tag', () => {
  /** Documents and mail written in German on purpose. */
  const GERMAN_ON_PURPOSE = new Set([
    'gremion-ui/src/lib/server/module-karenz/mail.ts',
    // the reminder mail: German first, English below
    'modules/calendar/app/lib/server/calendar/notification-scheduler.ts',
    // the room message of a chat poll with an action: one German text for the whole room
    'modules/messaging/app/lib/server/messages/poll-actions/message.ts',
  ])
  it('every use of the German tag is on the list of German documents', () => {
    const offenders = sources()
      .filter(({ key, path }) => !GERMAN_ON_PURPOSE.has(key) && /['"]de-DE['"]/.test(readFileSync(path, 'utf8')))
      .map(({ key }) => key)
    expect(offenders).toEqual([])
  })
})

describe('hard-coded German in code only shrinks (ratchet)', () => {
  const found = scan()
  const base = baseline as Record<string, number>

  it('finds the sources', () => {
    expect(sources().length).toBeGreaterThan(500)
  })

  // The files that hold German today are named in the baseline; any other file holds none.
  const keys = [...new Set([...Object.keys(found), ...Object.keys(base)])].sort()
  it.each(keys)('%s', (key) => {
    const n = found[key]?.length ?? 0
    const allowed = base[key] ?? 0
    expect(n, `${key}: more German literals than the baseline allows ${allowed}: ${JSON.stringify((found[key] ?? []).slice(0, 8))}`).toBeLessThanOrEqual(allowed)
    expect(n, `${key}: the baseline says ${allowed}, the file now holds ${n}: lower hard-coded-german-code.baseline.json`).toBe(allowed)
  })

  it('writes the baseline on request', () => {
    expect(typeof baseline, 'the baseline is a plain object').toBe('object')
    if (process.env.GREMION_WRITE_I18N_BASELINE !== '1') return
    const out: Record<string, number> = {}
    for (const key of Object.keys(found).sort()) out[key] = found[key]!.length
    writeFileSync(join(__dirname, 'hard-coded-german-code.baseline.json'), JSON.stringify(out, null, 2) + '\n')
    if (process.env.GREMION_I18N_RESIDUE_FILE) writeFileSync(process.env.GREMION_I18N_RESIDUE_FILE + '.code', JSON.stringify(found, null, 2) + '\n')
  })
})
