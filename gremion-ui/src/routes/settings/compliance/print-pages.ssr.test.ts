// @vitest-environment node
//
// The two print pages (Loeschkonzept, Verzeichnis von Verarbeitungstaetigkeiten) show the generated
// Markdown as formatted text, the same way the settings preview does: a table, bold text, no raw
// pipes or markers. A pipe inside a cell, which the Verzeichnis writes escaped, stays in its cell.
import { describe, expect, test, vi } from 'vitest'
import { render } from 'svelte/server'
import LoeschkonzeptPrint from './print/+page.svelte'
import VerzeichnisPrint from './verzeichnis-print/+page.svelte'
import { inLocale } from '$lib/i18n/in-locale.testkit'

// a server render: without this the catalogue takes this run for a browser and looks for a document
vi.mock('$app/environment', () => ({ browser: false, building: false, dev: true, version: 'test' }))
vi.mock('$app/state', () => ({ page: { data: {}, url: new URL('https://pilot.test/settings/compliance/print') } }))

const DOCUMENT = [
  '# Titel',
  '',
  '**Bezeichnung:** Fachschaft <script>alert(1)</script>',
  '',
  '| Zweck | Frist |',
  '|---|---|',
  '| Wahl \\| Abstimmung | **7 Tage** |',
].join('\n')

describe.each([
  ['Loeschkonzept', LoeschkonzeptPrint],
  ['Verzeichnis', VerzeichnisPrint],
])('%s print page', (_name, Page) => {
  const { body } = render(Page as never, { props: { data: { document: DOCUMENT } as never } })

  test('shows a table and bold text instead of the raw Markdown', () => {
    expect(body).toContain('<table')
    expect(body).toContain('<strong>7 Tage</strong>')
    expect(body).toContain('<strong>Bezeichnung:</strong>')
    expect(body).not.toContain('|---|')
    expect(body).not.toContain('<pre')
  })

  test('keeps an escaped pipe in its cell', () => {
    expect(body).toContain('>Wahl | Abstimmung</td>')
    expect((body.match(/<td[ >]/g) ?? []).length).toBe(2)
  })

  test('markup inside the text stays text', () => {
    expect(body).not.toContain('<script>alert(1)</script>')
    expect(body).toContain('&lt;script&gt;')
  })
})

// The page is declared German (GERMAN_ONLY_ROUTE_IDS), so its two controls carry their own language mark.
describe.each([
  ['Loeschkonzept', LoeschkonzeptPrint],
  ['Verzeichnis', VerzeichnisPrint],
])('%s print page: the controls above the document', (_name, Page) => {
  const controls = async (locale: 'de' | 'en') => {
    const body = await inLocale(locale, () => render(Page as never, { props: { data: { document: DOCUMENT } as never } }).body)
    const button = body.match(/<button([^>]*)>([\s\S]*?)<\/button>/)!
    const link = body.match(/<a href="\/settings\/compliance"([^>]*)>([\s\S]*?)<\/a>/)!
    return {
      button: [button[2]!.trim(), button[1]!.includes(`lang="${locale}"`)],
      link: [link[2]!.trim(), link[1]!.includes(`lang="${locale}"`)],
      body,
    }
  }

  test.each([
    ['de', 'Drucken / Als PDF speichern', '← Zurück'],
    ['en', 'Print / Save as PDF', '← Back'],
  ] as const)('are in the language %s and marked so', async (locale, print, back) => {
    const found = await controls(locale)
    expect(found.button).toEqual([print, true])
    expect(found.link).toEqual([back, true])
  })

  test('leave the document itself as it is for an English reader', async () => {
    expect((await controls('en')).body).toContain('<strong>Bezeichnung:</strong>')
  })
})
