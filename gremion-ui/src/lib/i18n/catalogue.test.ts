// TASK-062 TDD 3 (TRD-412): one catalogue, compiled by Paraglide, with no
// raw key reaching a DE or EN render.
//
// Guards, each falsifiable:
//   - de/en key sets are identical and non-empty (a dropped EN key goes RED);
//   - no empty translation;
//   - every catalogue key compiles to a Paraglide message reachable as
//     m['dotted.key'] (Q5) that returns the catalogue text per locale;
//   - every literal `$t('…')` key used anywhere in src/ exists in the
//     catalogue, so no consumer can render its raw key (e.g. `nav.files`).
import { describe, expect, test } from 'vitest'
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import { join, relative } from 'node:path'
import de from './messages/de.json'
import en from './messages/en.json'
import * as m from './paraglide/messages.js'
import { containsGerman, germanLetters, wordRe } from './german-words.testkit'
import { AUDIT_LOG_RECORD_DE, OPERATOR_DECISION_DE, RETENTION_CAVEATS, RETENTION_FIELDS } from '$lib/retention-tiers'

const SRC = join(__dirname, '..', '..')
const I18N = __dirname

type Catalogue = Record<string, string>
const catalogues: Record<'de' | 'en', Catalogue> = { de, en }
const messages = m as unknown as Record<string, (inputs?: object, options?: { locale?: 'de' | 'en' }) => string>

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (entry === 'node_modules' || entry === 'paraglide') continue
    if (statSync(full).isDirectory()) walk(full, out)
    else if ((entry.endsWith('.svelte') || entry.endsWith('.ts')) && !entry.endsWith('.test.ts')) out.push(full)
  }
  return out
}

describe('message catalogue (TASK-062 TDD 3)', () => {
  test('de and en carry the same, non-empty key set', () => {
    const deKeys = Object.keys(de).sort()
    const enKeys = Object.keys(en).sort()
    expect(deKeys.length).toBeGreaterThan(200)
    expect(enKeys).toEqual(deKeys)
  })

  test('German never writes end-to-end encryption half in English', () => {
    const mixed = Object.entries(de as Catalogue).filter(([, v]) => /end-to-end[ -]verschl/i.test(v))
    expect(mixed.map(([k]) => k)).toEqual([])
    expect((de as Catalogue)['votes.endEndEncryptedAnonymous']).toContain('Ende-zu-Ende-verschlüsselt')
    expect((de as Catalogue)['elections.endEndEncryptedAnonymous']).toContain('Ende-zu-Ende-verschlüsselt')
  })

  test('no translation is empty', () => {
    for (const [locale, catalogue] of Object.entries(catalogues)) {
      const empty = Object.entries(catalogue)
        .filter(([, v]) => typeof v !== 'string' || v.trim() === '')
        .map(([k]) => `${locale}:${k}`)
      expect(empty).toEqual([])
    }
  })

  test('both locales name the same placeholders in every message (a dropped {name} goes RED)', () => {
    const names = (text: string) => [...text.matchAll(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g)].map((m) => m[1]!)
    // Two locales may order the placeholders differently; the set of names must agree, with no exception: a
    // message that names a placeholder in one language names it in the other (a singular form names it too).
    const diverging = Object.keys(de).filter((key) => [...new Set(names((de as Catalogue)[key]!))].sort().join() !== [...new Set(names((en as Catalogue)[key]!))].sort().join())
    expect(diverging).toEqual([])
  })

  test('every key compiles to m[key] and renders its catalogue text per locale', () => {
    const missing: string[] = []
    const wrong: string[] = []
    for (const key of Object.keys(de)) {
      const fn = messages[key]
      if (typeof fn !== 'function') {
        missing.push(key)
        continue
      }
      for (const locale of ['de', 'en'] as const) {
        // A message with {name} placeholders renders the value it is handed (fu22: first parameterised messages).
        const inputs: Record<string, string> = {}
        for (const match of catalogues[locale][key]!.matchAll(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g)) inputs[match[1]!] = `[${match[1]}]`
        const expected = catalogues[locale][key]!.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, '[$1]')
        if (fn(inputs, { locale }) !== expected) wrong.push(`${locale}:${key}`)
      }
    }
    expect(missing).toEqual([])
    expect(wrong).toEqual([])
  })

  test('every literal $t() key used in src/ exists in the catalogue (no raw key can render)', () => {
    const used = new Map<string, string>()
    for (const file of walk(SRC)) {
      const text = readFileSync(file, 'utf8')
      for (const match of text.matchAll(/\$t\(\s*'([^']+)'\s*[,)]/g)) {
        used.set(match[1]!, relative(SRC, file))
      }
    }
    expect(used.size).toBeGreaterThan(20)
    const unknown = [...used].filter(([key]) => !(key in de)).map(([key, file]) => `${key} (${file})`)
    expect(unknown).toEqual([])
  })

  // The settings tab shows the retention sentences from the catalogue (English for an English person); the German
  // documents (the deletion concept) keep reading the constants. Both must say the same, or the tab and the document drift.
  test('the German retention texts of the catalogue equal the constants the documents read', () => {
    expect((de as Catalogue)['settings.retention.operatorDecision']).toBe(OPERATOR_DECISION_DE)
    expect((de as Catalogue)['settings.retention.auditRecord']).toBe(AUDIT_LOG_RECORD_DE)
    for (const field of RETENTION_FIELDS) {
      expect((de as Catalogue)[`settings.retention.caveat.${field}`], field).toBe(RETENTION_CAVEATS[field])
    }
  })

  test('the legacy TypeScript dictionaries are gone: one catalogue (brief §4)', () => {
    expect(existsSync(join(I18N, 'de.ts'))).toBe(false)
    expect(existsSync(join(I18N, 'en.ts'))).toBe(false)
  })
})

// fu22-english-complete: English mode is complete only if no English value is German.
// Guards over en.json, each falsifiable:
//   - no English value contains a German-only word or a German letter (a German remnant in the
//     English catalogue goes RED);
//   - no English value is identical to its German twin, except names and words both languages
//     share (a German value pasted into en.json goes RED).
describe('the English catalogue is English (fu22-english-complete)', () => {
  /**
   * Names, abbreviations and loanwords that are spelled the same in both languages, listed by VALUE (a
   * new key with the same word needs no new entry; a German sentence pasted into en.json still fails).
   */
  const SAME_IN_BOTH: ReadonlySet<string> = new Set([
    'Navigation',
    'Agenda',
    'Chat',
    'Newsletter',
    'Name',
    'Backups',
    'Deutsch',
    'English',
    'Normal',
    'System',
    'Organisation',
    'Export',
    'Link',
    'Status',
    'Status: {status}',
    '{liveVotesCount} live',
    'Quorum',
    'Details',
    'Start:',
    'Option',
    'Option {v}',
    'Helios · E2E',
    'Trustees',
    'Board',
    'Label',
    'LiveKit Bridge · Element Call',
    'LiveKit · Element Call',
    'PiP',
    'CALL · LIVE',
    '✓ OK',
    'Collabora Editor',
    'Name (optional)',
    '← Newsletter',
    // Loanwords and technical words both languages use as they are.
    'Domain',
    'Port',
    'Portal',
    'Instagram',
    'Live',
    'Final',
    'Chat',
    'Admin',
    'Administration',
    'Status:',
    'Editor',
    'ESC',
    'Slide {n}',
    // The two words of the list-import format (the first line of the pasted list), not prose.
    'email',
    'name',
    // Example values and addresses in a placeholder: not language.
    'https://{domain}',
    'https://…',
    'dpo@example.org',
    'smtp.example.de',
    'noreply@example.de',
    'stura.example.de',
    // The example option lines of the poll form ("Option A, B, C" reads the same in both languages).
    'Option A\nOption B\nOption C'
  ])
  // A language's own name is written in that language (the switch reads "Deutsch" in both locales).
  const OWN_LANGUAGE_NAME: ReadonlySet<string> = new Set(['settings.appearance.lang.de'])

  test('no English value contains a German-only word or a German letter', () => {
    const offenders = Object.entries(en as Catalogue)
      .filter(([key, value]) => !OWN_LANGUAGE_NAME.has(key) && (containsGerman(value)))
      .map(([key, value]) => `${key}: ${value}`)
    expect(offenders).toEqual([])
  })

  // No blanket exemption for a one-word value: a German word pasted into en.json (a button label that
  // reads the same by accident of a copy) must be named here, value by value, to stay.
  test('no English value is identical to its German value, except names and shared words', () => {
    const identical = Object.keys(de as Catalogue)
      .filter((key) => (en as Catalogue)[key] === (de as Catalogue)[key] && !SAME_IN_BOTH.has((de as Catalogue)[key]!))
      .map((key) => `${key}: ${(de as Catalogue)[key]}`)
    expect(identical).toEqual([])
  })

  test('the allow-list holds no stale entry (each value is still identical under some key)', () => {
    const identicalValues = new Set(Object.keys(de).filter((key) => (en as Catalogue)[key] === (de as Catalogue)[key]).map((key) => (de as Catalogue)[key]!))
    for (const value of SAME_IN_BOTH) expect(identicalValues.has(value), `${value} is no longer identical in any key`).toBe(true)
  })

  test('the German-only word list does catch German (the probe)', () => {
    for (const probe of ['Protokoll anlegen', 'Delete the Ordner', 'Abstimmung läuft', 'Please wait und retry', 'Keine items'])
      expect(wordRe.test(probe) || germanLetters.test(probe), probe).toBe(true)
    for (const clean of ['Save minutes', 'Delete the folder', 'Vote in progress', 'Matrix · Chat'])
      expect(wordRe.test(clean) || germanLetters.test(clean), clean).toBe(false)
  })
})
