// fu22-english-complete: the third part of the ratchet. content-locale.test.ts counts the German the markup of a PAGE TREE
// holds (a +page.svelte, its nested layouts, the components it imports); hard-coded-german-code.test.ts counts the German
// of the string literals in <script> blocks and .ts files. A component that no page imports (the top bar, the navigation
// drawer, the notification bell, the call window, everything the root layout renders) was in neither. This reads the
// markup of EVERY component of the product, the kernel UI and the modules' app halves, by file.
//
// The count per file may only SHRINK (hard-coded-german-components.baseline.json): a new literal fails the guard, and so
// does a baseline entry higher than the file now holds, so the file is the honest list of what is left. What is left is
// German by design: the legal documents (German-only), the document titles of the two print views, test fixtures, and
// the vault module (a disabled module whose pages are German-only). It is listed in the unit's report.
//
// GREMION_WRITE_I18N_BASELINE=1 rewrites the baseline from the scan (review the diff).
import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { parse } from 'svelte/compiler'
import baseline from './hard-coded-german-components.baseline.json'
import { NOT_TRANSLATED, literalTexts } from './german-markup.testkit'

const REPO = join(__dirname, '..', '..', '..', '..')
const UI_SRC = join(REPO, 'gremion-ui', 'src')
const MODULES = join(REPO, 'modules')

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

/**
 * Fixtures and test helpers; the legal texts are German by design. The print views are read: their documents come from
 * data, and the controls above them are in the person's language (their two German document titles are in the baseline).
 */
const EXCLUDED = /[\\/](fixtures|__tests__|legal)[\\/]|\.test\.svelte$|LegalDoc\.svelte$/

function sources(): Array<{ key: string; path: string }> {
  const moduleApps = readdirSync(MODULES)
    .map((id) => join(MODULES, id, 'app'))
    .filter((dir) => existsSync(dir))
  const files: Array<{ key: string; path: string }> = []
  for (const app of moduleApps) for (const path of filesUnder(app)) files.push({ key: relative(REPO, path).split(sep).join('/'), path })
  for (const path of filesUnder(UI_SRC)) {
    // gremion-ui/src carries a copy of each module file (interim-module-overlay.mjs): the module's file is the source.
    if (moduleApps.some((app) => existsSync(join(app, relative(UI_SRC, path))))) continue
    files.push({ key: relative(REPO, path).split(sep).join('/'), path })
  }
  return files.filter((f) => f.path.endsWith('.svelte') && !EXCLUDED.test(f.path))
}

/** The hard-coded literals of a component's markup, without the names that are the same in every language. */
export function markupGermanLiterals(source: string): string[] {
  const ast = parse(source, { modern: true }) as unknown as { fragment: unknown }
  return literalTexts(ast.fragment, []).filter((text) => !NOT_TRANSLATED.has(text))
}

function scan(): Record<string, string[]> {
  const found: Record<string, string[]> = {}
  for (const { key, path } of sources()) {
    let literals: string[]
    try {
      literals = markupGermanLiterals(readFileSync(path, 'utf8'))
    } catch (err) {
      throw new Error(`${key}: ${err instanceof Error ? err.message : 'the file could not be parsed'}`)
    }
    if (literals.length > 0) found[key] = literals
  }
  return found
}

describe('the proof itself', () => {
  it('finds a German label in a plain attribute, a prop, a ternary and a template; not a catalogue call', () => {
    expect(markupGermanLiterals(`<button aria-label="Schließen">x</button>`)).toEqual(['Schließen'])
    expect(markupGermanLiterals(`<Composer ariaLabel="Inhalt bearbeiten" />`)).toEqual(['Inhalt bearbeiten'])
    expect(markupGermanLiterals(`<div aria-label={open ? $t('a.b') : 'Benachrichtigungen'}></div>`)).toEqual(['Benachrichtigungen'])
    expect(markupGermanLiterals(`<div aria-label={a ? 'Videoanruf — Vollbild' : 'Videoanruf'}></div>`)).toEqual(['Videoanruf — Vollbild', 'Videoanruf'])
    expect(markupGermanLiterals(`<Composer ariaLabel={$t('content.editContent')} />`)).toEqual([])
    expect(markupGermanLiterals(`<span>Matrix</span>`)).toEqual([])
  })
})

// fu22 review round 3: the call arguments and the prop names the first version of the scan did not enter.
describe('the proof itself: helper arguments and more props', () => {
  it('finds a German string handed to a helper inside the markup, not a catalogue call or an English argument', () => {
    expect(markupGermanLiterals(`<p>{countLabel(n, 'Mitglied', 'Mitglieder')}</p>`)).toEqual(['Mitglied', 'Mitglieder'])
    expect(markupGermanLiterals(`<p>{countLabel(n, a ? 'Stimme' : 'Stimmen')}</p>`)).toEqual(['Stimme', 'Stimmen'])
    expect(markupGermanLiterals(`<p>{$t('a.b', { n })}</p>`)).toEqual([])
    expect(markupGermanLiterals(`<p>{formatDate(d, 'long')}</p>`)).toEqual([])
    expect(markupGermanLiterals(`<p>{sourceLabel(row, $t('x.manual'))}</p>`)).toEqual([])
  })
  it('finds a German inputLabel prop', () => {
    expect(markupGermanLiterals(`<DateField inputLabel="Wiederholung endet am" />`)).toEqual(['Wiederholung endet am'])
    expect(markupGermanLiterals(`<DateField inputLabel={$t('calendar.repeatEnds')} />`)).toEqual([])
  })
})

// fu22 review round 5: the markup constructs that hold an expression without being an {expression} tag.
describe('the proof itself: each lists, const tags, html tags and render calls', () => {
  it('finds a German literal in the array an {#each} walks, plain or as a label of an object', () => {
    expect(markupGermanLiterals(`{#each ['Speichern', 'Abbrechen'] as word}<i>{word}</i>{/each}`)).toEqual(['Speichern', 'Abbrechen'])
    expect(markupGermanLiterals(`{#each [{ id: 'a', label: 'Mitglieder anzeigen' }, { id: 'b', label: $t('x.y') }] as o}<i>{o.label}</i>{/each}`)).toEqual(['Mitglieder anzeigen'])
    expect(markupGermanLiterals(`{#each ['primary', 'secondary'] as kind}<i class={kind}></i>{/each}`)).toEqual([])
    expect(markupGermanLiterals(`{#each rows as row}<i>{row}</i>{/each}`)).toEqual([])
  })
  it('finds a German literal in a {@const} declaration, not an English class name', () => {
    expect(markupGermanLiterals(`{#if a}{@const label = open ? 'Zugriff gewährt' : $t('a.b')}<i>{label}</i>{/if}`)).toEqual(['Zugriff gewährt'])
    expect(markupGermanLiterals(`{#if a}{@const tone = open ? 'primary' : 'muted'}<i class={tone}></i>{/if}`)).toEqual([])
  })
  it('finds German text in an {@html} string and in the arguments of a {@render} call', () => {
    expect(markupGermanLiterals(`{@html '<b>Nicht gespeichert</b>'}`)).toEqual(['Nicht gespeichert'])
    expect(markupGermanLiterals(`{@html sanitized}`)).toEqual([])
    expect(markupGermanLiterals(`{@render row('Keine Einträge vorhanden')}`)).toEqual(['Keine Einträge vorhanden'])
    expect(markupGermanLiterals(`{@render row($t('a.b'))}`)).toEqual([])
  })
})

describe('hard-coded German in the markup of every component only shrinks (ratchet)', () => {
  const found = scan()
  const base = baseline as Record<string, number>

  it('finds the components', () => {
    expect(sources().length).toBeGreaterThan(100)
  })

  const keys = [...new Set([...Object.keys(found), ...Object.keys(base)])].sort()
  it.each(keys)('%s', (key) => {
    const n = found[key]?.length ?? 0
    const allowed = base[key] ?? 0
    expect(n, `${key}: more hard-coded text than the baseline allows ${allowed}: ${JSON.stringify((found[key] ?? []).slice(0, 8))}`).toBeLessThanOrEqual(allowed)
    expect(n, `${key}: the baseline says ${allowed}, the file now holds ${n}: lower hard-coded-german-components.baseline.json`).toBe(allowed)
  })

  it('writes the baseline on request', () => {
    expect(typeof baseline, 'the baseline is a plain object').toBe('object')
    if (process.env.GREMION_WRITE_I18N_BASELINE !== '1') return
    const out: Record<string, number> = {}
    for (const key of Object.keys(found).sort()) out[key] = found[key]!.length
    writeFileSync(join(__dirname, 'hard-coded-german-components.baseline.json'), JSON.stringify(out, null, 2) + '\n')
    if (process.env.GREMION_I18N_RESIDUE_FILE) writeFileSync(process.env.GREMION_I18N_RESIDUE_FILE + '.components', JSON.stringify(found, null, 2) + '\n')
  })
})
