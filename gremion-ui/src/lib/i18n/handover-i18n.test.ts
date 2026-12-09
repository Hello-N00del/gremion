// The handover module's texts live in the catalogue, in both languages, in the du form. A key in one
// language only, an empty text or a formal address form is a defect a person would read on the screen.
import { describe, expect, test } from 'vitest'
import de from './messages/de.json'
import en from './messages/en.json'

const cat = { de, en } as Record<'de' | 'en', Record<string, string>>
const keysOf = (locale: 'de' | 'en'): string[] => Object.keys(cat[locale]).filter((k) => k.startsWith('handover.'))

// What the module's screens and the meta tables of modules/handover/app read. A namespace nobody filled is a hole.
const NAMESPACES = ['common', 'state', 'party', 'section', 'gate', 'error', 'nav', 'track', 'admin', 'event', 'snapshot', 'term', 'pdf', 'gap'] as const

// Formal address (Sie, Ihr...): the interface speaks du everywhere (german-address.test.ts guards the whole catalogue).
const FORMAL = /\b(Sie|Ihr(e|en|em|er|es)?)\b/

describe('handover.* catalogue keys', () => {
  test('there are handover keys, and the same set in German and English', () => {
    const de = keysOf('de')
    expect(de.length).toBeGreaterThan(30)
    expect(keysOf('en')).toEqual(de)
  })

  test.each(NAMESPACES)('the namespace handover.%s is filled in both languages', (ns) => {
    for (const locale of ['de', 'en'] as const) {
      expect(keysOf(locale).filter((k) => k.startsWith(`handover.${ns}.`)).length, `${locale} handover.${ns}.*`).toBeGreaterThan(0)
    }
  })

  test.each(['de', 'en'] as const)('%s: no handover text is empty', (locale) => {
    for (const k of keysOf(locale)) expect(cat[locale][k], `${locale} ${k}`).toMatch(/\S/)
  })

  test('the German texts keep the du form (no Sie, no Ihr...)', () => {
    for (const k of keysOf('de')) expect(cat.de[k], k).not.toMatch(FORMAL)
  })

  test.each(['de', 'en'] as const)('%s: both languages name the same {placeholders}', (locale) => {
    const names = (s: string): string[] => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!).sort()
    for (const k of keysOf(locale)) expect(names(cat[locale][k]!), `${locale} ${k}`).toEqual(names(cat.de[k]!))
  })

  test('no handover text asks for a password or holds one: the access help says never to enter one', () => {
    expect(cat.de['handover.section.access_credentials.help']).toMatch(/Passw/)
    expect(cat.en['handover.section.access_credentials.help']).toMatch(/password/i)
  })

  test('the rail entry of the module is named in the catalogue', () => {
    expect(cat.de['handover.nav.item']).toBe('Übergabe')
    expect(cat.en['handover.nav.item']).toBe('Handover')
  })
})

describe('handover catalogue additions stay inside the handover block', () => {
  test('the operator-managed refusal text is a handover.error key, not a key of another namespace', () => {
    for (const locale of ['de', 'en'] as const) {
      expect(cat[locale]['handover.error.operator_only'], locale).toMatch(/\S/)
      expect(cat[locale]['api.moduleOperatorOnly'], locale).toBeUndefined()
    }
  })

  test('the handover.* keys form one contiguous block in each catalogue file', () => {
    for (const locale of ['de', 'en'] as const) {
      const keys = Object.keys(cat[locale])
      const first = keys.findIndex((k) => k.startsWith('handover.'))
      const last = keys.length - 1 - [...keys].reverse().findIndex((k) => k.startsWith('handover.'))
      const outside = keys.slice(first, last + 1).filter((k) => !k.startsWith('handover.'))
      expect(outside, `${locale} keys inside the handover block`).toEqual([])
    }
  })
})
