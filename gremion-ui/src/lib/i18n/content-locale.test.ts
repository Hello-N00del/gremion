// fu22-english-complete (operator decision 2026-12-03): `<html lang>` names the
// language the page is rendered in, the person's locale, on every route and on
// the +error page. Only a page whose content is a German-only document (the
// legal texts, the compliance print views: GERMAN_ONLY_ROUTE_IDS) is declared
// German. This reverses the R26-TRAIN4-FIX rule (2026-09-27), which declared a
// route German until it was proven translated.
//
// What stays mechanical is the proof of how much hard-coded text is left. The
// scan below walks the real route tree (every +page.svelte, its nested
// +layout.svelte files and every .svelte component they import, recursively)
// and finds the literals a person would read: a text node or a user-facing
// attribute (title, aria-label, placeholder, ...). A hard-coded string in this
// codebase is German (UX-015 German-first). The count per route may only
// SHRINK (hard-coded-german.baseline.json): a new literal in a page fails the
// guard, and so does a baseline entry that is higher than what the page now
// holds, so the list is the honest residual list of the unit. A part marked
// lang="de" is German on purpose (WCAG 3.1.2) and does not count, nor does a
// product name from NOT_TRANSLATED.
import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { parse } from 'svelte/compiler'
import { KERNEL_BARE_PREFIXES } from '$lib/components/layout/shell-route'
import baseline from './hard-coded-german.baseline.json'
import {
  GERMAN_ONLY_ROUTE_IDS,
  UI_LOCALE_ATTRIBUTE,
  contentLocaleFor,
  htmlLangAttributes,
  isGermanOnlyRoute,
  syncDocumentLang,
  uiLocaleOf
} from './content-locale'

const ROUTES = join(__dirname, '..', '..', 'routes')
const SRC = join(ROUTES, '..')

describe('contentLocaleFor (route id)', () => {
  it.each([
    // The shell routes that used to be declared German: the person's locale now.
    ['/', 'en'],
    ['/beschluesse', 'en'],
    ['/protokolle', 'en'],
    ['/systemstatus', 'en'],
    ['/committees', 'en'],
    ['/portal', 'en'],
    ['/members', 'en'],
    ['/members/committees/new', 'en'],
    ['/members/committees/[id]', 'en'],
    ['/members/committees/[id]/beschluesse', 'en'],
    ['/members/committees/[id]/protokolle', 'en'],
    ['/members/committees/[id]/protokolle/[protocolId]', 'en'],
    ['/settings', 'en'],
    ['/settings/[section]', 'en'],
    ['/auth/login', 'en'],
    ['/auth/step-up', 'en'],
    ['/auth/logout', 'en'],
    // A route nobody has classified yet follows the person.
    ['/some/new/route', 'en'],
    // No matching route: the +error page.
    [null, 'en'],
    [undefined, 'en'],
    // German-only documents.
    ['/legal/impressum', 'de'],
    ['/legal/datenschutz', 'de'],
    ['/legal/barrierefreiheit', 'de'],
    ['/settings/compliance/print', 'de'],
    ['/settings/compliance/verzeichnis-print', 'de']
  ] as const)('%s -> %s for an English person', (routeId, expected) => {
    expect(contentLocaleFor(routeId, 'en')).toBe(expected)
  })

  it('a German person gets German everywhere', () => {
    for (const id of ['/', '/auth/login', '/beschluesse', '/legal/impressum', null]) expect(contentLocaleFor(id, 'de')).toBe('de')
  })

  it('isGermanOnlyRoute is false for the error page and for an unknown route', () => {
    expect(isGermanOnlyRoute(null)).toBe(false)
    expect(isGermanOnlyRoute(undefined)).toBe(false)
    expect(isGermanOnlyRoute('/some/new/route')).toBe(false)
  })
})

describe('htmlLangAttributes', () => {
  it('names the content language, and the person locale only where it differs', () => {
    expect(htmlLangAttributes('en', 'en')).toBe('lang="en"')
    expect(htmlLangAttributes('de', 'de')).toBe('lang="de"')
    expect(htmlLangAttributes('de', 'en')).toBe(`lang="de" ${UI_LOCALE_ATTRIBUTE}="en"`)
  })
})

/** A stand-in for document.documentElement that records every write. */
function fakeRoot(lang: string, attrs: Record<string, string> = {}) {
  const writes: string[] = []
  const store = new Map(Object.entries(attrs))
  return {
    writes,
    get lang() {
      return lang
    },
    set lang(value: string) {
      writes.push(`lang=${value}`)
      lang = value
    },
    getAttribute: (name: string) => store.get(name) ?? null,
    setAttribute: (name: string, value: string) => {
      writes.push(`${name}=${value}`)
      store.set(name, value)
    },
    removeAttribute: (name: string) => {
      writes.push(`-${name}`)
      store.delete(name)
    }
  }
}

describe('uiLocaleOf', () => {
  it('the person locale: data-ui-locale when the page is declared in another language, else lang', () => {
    expect(uiLocaleOf(fakeRoot('de', { [UI_LOCALE_ATTRIBUTE]: 'en' }))).toBe('en')
    expect(uiLocaleOf(fakeRoot('en'))).toBe('en')
    expect(uiLocaleOf(fakeRoot('de'))).toBe('de')
    expect(uiLocaleOf(fakeRoot('xx'))).toBe('de')
  })
})

describe('syncDocumentLang (client-side navigation, root +layout.svelte)', () => {
  it('shell page -> shell page for an English person: nothing is written (lang stays en)', () => {
    const root = fakeRoot('en')
    syncDocumentLang(root, '/beschluesse')
    syncDocumentLang(root, '/settings/[section]')
    syncDocumentLang(root, null)
    expect(root.lang).toBe('en')
    expect(root.writes).toEqual([])
  })

  it('English page -> legal page: lang becomes de and the person locale is kept aside', () => {
    const root = fakeRoot('en')
    syncDocumentLang(root, '/legal/impressum')
    expect(root.lang).toBe('de')
    expect(root.getAttribute(UI_LOCALE_ATTRIBUTE)).toBe('en')
  })

  it('legal page (served lang="de" data-ui-locale="en") -> shell page: lang returns to en', () => {
    const root = fakeRoot('de', { [UI_LOCALE_ATTRIBUTE]: 'en' })
    syncDocumentLang(root, '/protokolle')
    expect(root.lang).toBe('en')
    expect(root.getAttribute(UI_LOCALE_ATTRIBUTE)).toBeNull()
  })

  it('a navigation that keeps the language writes nothing (no lang mutation)', () => {
    for (const [lang, id] of [
      ['en', '/auth/login'],
      ['en', '/'],
      ['de', '/'],
      ['de', '/legal/datenschutz'],
      ['de', '/beschluesse']
    ] as const) {
      const root = fakeRoot(lang)
      syncDocumentLang(root, id)
      expect(root.writes).toEqual([])
    }
    const onLegal = fakeRoot('de', { [UI_LOCALE_ATTRIBUTE]: 'en' })
    syncDocumentLang(onLegal, '/legal/impressum')
    expect(onLegal.writes).toEqual([])
  })
})

/** Every file below a directory, recursively. */
function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? filesUnder(path) : [path]
  })
}

const CATALOGUE = /\$lib\/i18n['/]|paraglide\/messages/

/** The .svelte files a component imports ($lib/... or relative). */
function svelteImports(file: string): string[] {
  const source = readFileSync(file, 'utf8')
  return [...source.matchAll(/from\s+['"]([^'"]+\.svelte)['"]/g)]
    .map((m) => m[1]!)
    .map((spec) =>
      spec.startsWith('$lib/') ? join(SRC, 'lib', spec.slice(5)) : spec.startsWith('.') ? join(dirname(file), spec) : null
    )
    .filter((p): p is string => p !== null && existsSync(p))
}

/** Attributes and component props whose literal value is read or shown to a person. */
const USER_FACING = new Set([
  'title',
  'label',
  'placeholder',
  'alt',
  'aria-label',
  'aria-description',
  'aria-roledescription',
  'aria-valuetext',
  'heading',
  'subtitle',
  'description',
  'eyebrow',
  'hint',
  'text'
])

/** Literals that are product names, units or symbols, the same in every language. */
const NOT_TRANSLATED: ReadonlySet<string> = new Set([
  'Matrix',
  'Helios',
  'Nextcloud',
  'Nextcloud Polls',
  'Collabora',
  'Keycloak',
  'Element Call',
  'LiveKit',
  'ElGamal · 4096 bit',
  'HELIOS',
  'HELIOS · E2E',
  'OK',
  'AGPL-3.0'
])

type AstNode = { type?: string; [key: string]: unknown }

/** Keys of the modern Svelte AST under which markup continues. */
const MARKUP_KEYS = ['fragment', 'nodes', 'attributes', 'consequent', 'alternate', 'body', 'fallback', 'pending', 'then', 'catch']

function staticAttribute(node: AstNode, name: string): string | null {
  const attr = (node.attributes as AstNode[] | undefined)?.find((a) => a.type === 'Attribute' && a.name === name)
  const value = attr?.value
  return Array.isArray(value) && value.length === 1 && (value[0] as AstNode).type === 'Text'
    ? String((value[0] as AstNode).data)
    : null
}

/**
 * The text a JavaScript expression can put on the page: its string literals and template-literal text, found
 * through the value positions only (conditional branches, `||`/`&&`/`??` operands, `+` concatenation, template
 * parts). Call arguments ($t('a.b'), a function name), comparison operands (x === 'deciding') and member keys
 * are not text on the page and are not entered.
 */
function expressionTexts(node: unknown, out: string[]): string[] {
  if (!node || typeof node !== 'object') return out
  const n = node as AstNode
  switch (n.type) {
    case 'Literal':
      if (typeof n.value === 'string' && /\p{L}{2,}/u.test(n.value.trim())) out.push(n.value.trim())
      break
    case 'TemplateLiteral':
      for (const quasi of n.quasis as Array<{ value: { cooked?: string | null } }>) {
        const text = (quasi.value.cooked ?? '').trim()
        if (/\p{L}{2,}/u.test(text)) out.push(text)
      }
      for (const e of n.expressions as unknown[]) expressionTexts(e, out)
      break
    case 'ConditionalExpression':
      expressionTexts(n.consequent, out)
      expressionTexts(n.alternate, out)
      break
    case 'LogicalExpression':
      expressionTexts(n.left, out)
      expressionTexts(n.right, out)
      break
    case 'BinaryExpression':
      if (n.operator === '+') {
        expressionTexts(n.left, out)
        expressionTexts(n.right, out)
      }
      break
    case 'ChainExpression':
    case 'TSAsExpression':
    case 'TSNonNullExpression':
      expressionTexts(n.expression, out)
      break
    default:
      break
  }
  return out
}

/** Hard-coded, human-readable text in a component's markup (script, style and parts marked lang="de" excluded). */
function literalTexts(node: unknown, out: string[]): string[] {
  if (Array.isArray(node)) {
    for (const n of node) literalTexts(n, out)
    return out
  }
  if (!node || typeof node !== 'object') return out
  const n = node as AstNode
  if (n.type === 'Text') {
    const text = String(n.data).trim()
    if (/\p{L}{2,}/u.test(text)) out.push(text)
    return out
  }
  // {expression} in the markup: a ternary, a fallback or a template literal can hold text just as a text node does.
  if (n.type === 'ExpressionTag') return expressionTexts(n.expression, out)
  if (n.type === 'Attribute') {
    // value is true (bare attribute), one ExpressionTag (title={...}) or an array of Text / ExpressionTag parts.
    if (USER_FACING.has(String(n.name)) && n.value && typeof n.value === 'object') literalTexts(n.value, out)
    return out
  }
  if ((n.type === 'RegularElement' || n.type === 'SvelteElement') && (n.name === 'script' || n.name === 'style')) return out
  // A part marked German on purpose (WCAG 3.1.2), e.g. the root layout's skip link.
  if (n.type === 'RegularElement' && staticAttribute(n, 'lang') === 'de') return out
  for (const key of MARKUP_KEYS) literalTexts(n[key], out)
  return out
}

interface Evidence {
  catalogue: boolean
  literals: string[]
}

/** Walks a component and every .svelte component it imports. */
function evidenceFor(files: string[]): Evidence {
  const seen = new Set<string>()
  const evidence: Evidence = { catalogue: false, literals: [] }
  const visit = (file: string) => {
    if (seen.has(file)) return
    seen.add(file)
    const source = readFileSync(file, 'utf8')
    if (CATALOGUE.test(source)) evidence.catalogue = true
    const ast = parse(source, { modern: true }) as unknown as { fragment: unknown }
    for (const text of literalTexts(ast.fragment, [])) evidence.literals.push(`${relative(SRC, file)}: ${text}`)
    for (const f of svelteImports(file)) visit(f)
  }
  for (const f of files) visit(f)
  return evidence
}

/** A page's own +page.svelte plus every nested +layout.svelte above it (the root layout is the shell, not the page). */
function pageTree(pageFile: string): string[] {
  const files = [pageFile]
  for (let dir = dirname(pageFile); dir !== ROUTES && dir.startsWith(ROUTES); dir = dirname(dir)) {
    const layout = join(dir, '+layout.svelte')
    if (existsSync(layout)) files.push(layout)
  }
  return files
}

describe('the proof itself', () => {
  const probe = (markup: string) => literalTexts(parse(markup, { modern: true }).fragment, [])

  it('finds hard-coded text nodes and user-facing attributes, not code, classes or marked German parts', () => {
    expect(probe('<h1>Mitglieder</h1>')).toEqual(['Mitglieder'])
    expect(probe('<PageTitle title="Übersicht" />')).toEqual(['Übersicht'])
    expect(probe('<button aria-label="Schließen">✕</button>')).toEqual(['Schließen'])
    expect(probe('{#if x}<p>Keine Einträge</p>{:else}<p>{$t("a.b")}</p>{/if}')).toEqual(['Keine Einträge'])
    expect(probe('<p class="text-sm text-ink">{$t("a.b")} · {n}</p>')).toEqual([])
    expect(probe('<a lang="de" href="#main">Zum Inhalt springen</a>')).toEqual([])
  })

  // Literals inside expressions are text on the page too: a ternary branch, a fallback, a template literal.
  it("finds text inside expressions: a ternary title, a template aria-label, a fallback, a text-position ternary", () => {
    expect(probe(`<span title={a ? $t('x.y') : 'Beratend'}>x</span>`)).toEqual(['Beratend'])
    expect(probe('<button aria-label={`Verwalten — ${node.label}`}>x</button>')).toEqual(['Verwalten —'])
    expect(probe(`<p>{c ? 'Keine Optionen' : ''}</p>`)).toEqual(['Keine Optionen'])
    expect(probe(`<p>{name || 'Unbekannt'}</p>`)).toEqual(['Unbekannt'])
    expect(probe(`<Foo title={'Erledigt: ' + item.text} />`)).toEqual(['Erledigt:'])
    expect(probe(`<Foo placeholder={a ? 'Suche' : $t('b.c')} />`)).toEqual(['Suche'])
  })

  it('does not count what is not text: catalogue calls, comparisons, member keys, classes, short codes', () => {
    expect(probe(`<span title={$t('committee.decisionMaking')}>{$t('a.b')}</span>`)).toEqual([])
    expect(probe(`<p>{n.authority === 'deciding' ? $t('a.b') : $t('c.d')}</p>`)).toEqual([])
    expect(probe(`<p class={active ? 'text-ink' : 'text-muted'}>{row['title']}</p>`)).toEqual([])
    expect(probe(`<p>{x ? '✓' : '–'}</p>`)).toEqual([])
    expect(probe(`<p>{fmt('Datum', x)}</p>`)).toEqual([])
  })
})

// The ratchet. For every page: the hard-coded literals its tree still holds may
// not exceed the baseline (which may only fall), and a baseline entry that is
// higher than the page now holds fails too, so the file is always the true list.
describe('hard-coded German in the page trees only shrinks (ratchet)', () => {
  const pages = filesUnder(ROUTES)
    .filter((f) => f.endsWith(`${sep}+page.svelte`))
    .map((file) => {
      const dir = relative(ROUTES, dirname(file)).split(sep).filter(Boolean).join('/')
      return { file, id: '/' + dir }
    })
  const base = baseline as Record<string, number>

  it('finds the pages', () => {
    expect(pages.length).toBeGreaterThanOrEqual(20)
    expect(pages.map((p) => p.id)).toContain('/beschluesse')
  })

  // A German-only document (GERMAN_ONLY_ROUTE_IDS) is German by design and not counted.
  it.each(pages.filter((p) => !isGermanOnlyRoute(p.id)))('$id', ({ file, id }) => {
    const found = evidenceFor(pageTree(file)).literals.filter((l) => !NOT_TRANSLATED.has(l.slice(l.indexOf(': ') + 2)))
    const allowed = base[id] ?? 0
    expect(found.length, `${id}: more hard-coded text than the baseline allows ${allowed}: ${JSON.stringify(found.slice(0, 8))}`).toBeLessThanOrEqual(allowed)
    expect(found.length, `${id}: the baseline says ${allowed}, the page now holds ${found.length}: lower hard-coded-german.baseline.json`).toBe(allowed)
  })

  it('the +error page (no route matched) is held to the same ratchet', () => {
    const found = evidenceFor([join(ROUTES, '+error.svelte')]).literals.filter((l) => !NOT_TRANSLATED.has(l.slice(l.indexOf(': ') + 2)))
    expect(found.length, JSON.stringify(found)).toBe(base['(error)'] ?? 0)
  })

  it('every baseline entry names a real page', () => {
    const ids = new Set(pages.map((p) => p.id))
    for (const id of Object.keys(base)) expect(id === '(error)' || ids.has(id), id).toBe(true)
  })

  it('every German-only route id names a real page (no stale entries)', () => {
    const ids = new Set(pages.map((p) => p.id))
    for (const id of GERMAN_ONLY_ROUTE_IDS) expect(ids.has(id), id).toBe(true)
  })

  it('the bare-route rule the root layout applies is unchanged (the legal pages stay outside the shell)', () => {
    expect([...KERNEL_BARE_PREFIXES]).toEqual(['/auth', '/legal', '/setup'])
    const src = readFileSync(join(ROUTES, '+layout.svelte'), 'utf8')
    expect(src).toMatch(/from '\$lib\/components\/layout\/shell-route'/)
    expect(src).toMatch(/isShellPath\(\$page\.url\.pathname, bareRoutes\)/)
  })

  const layout = readFileSync(join(ROUTES, '+layout.svelte'), 'utf8')

  it('the root layout keeps <html lang> in step on client-side navigation, and again once it has landed', () => {
    expect(layout).toMatch(/onNavigate\(\(\{ to \}\) => \{\s*if \(to\) syncDocumentLang\(document\.documentElement, to\.route\.id\)/)
    expect(layout).toMatch(/afterNavigate\(\(\{ to \}\) => \{\s*if \(to\) syncDocumentLang\(document\.documentElement, to\.route\.id\)/)
  })

  // The chrome speaks the person's locale on every page; the page's declared language goes along so the shell
  // can mark chrome that differs (WCAG 3.1.2), which only happens on a German-only document.
  it("the root layout renders the shell chrome in the person's locale and hands it the page's declared language", () => {
    expect(layout).toMatch(/<AppShell[^>]*\blocale=\{uiLocale\}/)
    expect(layout).toMatch(/<AppShell[^>]*\{pageLocale\}/)
    expect(layout).toMatch(/let pageLocale = \$derived\(contentLocaleFor\(\$page\.route\.id, uiLocale\)\)/)
  })

  // GREMION_WRITE_I18N_BASELINE=1 rewrites the baseline from the scan (run it after lowering the text, review the diff).
  it('writes the baseline on request', async () => {
    expect(typeof baseline, 'the baseline is a plain object').toBe('object')
    if (process.env.GREMION_WRITE_I18N_BASELINE !== '1') return
    const out: Record<string, number> = {}
    const detail: Record<string, string[]> = {}
    for (const { file, id } of pages.filter((p) => !isGermanOnlyRoute(p.id))) {
      const found = evidenceFor(pageTree(file)).literals.filter((l) => !NOT_TRANSLATED.has(l.slice(l.indexOf(': ') + 2)))
      if (found.length > 0) {
        out[id] = found.length
        detail[id] = found
      }
    }
    // GREMION_I18N_RESIDUE_FILE=<path> also writes WHICH literals are left, page by page.
    if (process.env.GREMION_I18N_RESIDUE_FILE) {
      const { writeFileSync: write } = await import('node:fs')
      write(process.env.GREMION_I18N_RESIDUE_FILE, JSON.stringify(detail, null, 2) + '\n')
    }
    const n = evidenceFor([join(ROUTES, '+error.svelte')]).literals.filter((l) => !NOT_TRANSLATED.has(l.slice(l.indexOf(': ') + 2))).length
    if (n > 0) out['(error)'] = n
    const { writeFileSync } = await import('node:fs')
    writeFileSync(join(__dirname, 'hard-coded-german.baseline.json'), JSON.stringify(out, null, 2) + '\n')
  })
})
