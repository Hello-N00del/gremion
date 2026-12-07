// Settings > Module: the intro must not repeat the page subtitle (the test pass of 2026-12-06 found the same sentence twice
// in a row), and every reason the availability helper can give has its text in both catalogues.
import { describe, expect, test } from 'vitest'
import de from './messages/de.json'
import en from './messages/en.json'
import { UNAVAILABLE_CODES } from '$lib/modules/availability'

type Catalogue = Record<string, string>
const cat: Record<'de' | 'en', Catalogue> = { de, en }

describe('settings module texts', () => {
  // The German subtitle splits its verb ("... einschalten") where the intro would put it first ("... schaltest du ... ein"),
  // so a substring test passes on a restatement; compare the content words instead.
  const words = (text: string): Set<string> => new Set((text.toLowerCase().match(/[a-zäöüß]{5,}/g) ?? []))
  test.each(['de', 'en'] as const)('%s: the intro does not restate the subtitle', (locale) => {
    const subtitle = cat[locale]['settings.subtitle.module']!
    const intro = cat[locale]['settings.modules.intro']!
    const shared = [...words(subtitle)].filter((w) => words(intro).has(w))
    expect(shared).toEqual([])
    expect(intro.trim()).not.toBe(subtitle.trim())
  })

  test('the German intro keeps the du form', () => {
    expect(de['settings.modules.intro']).not.toMatch(/\b(Sie|Ihr\w*|schalten Sie)\b/)
  })

  test('the helper gives exactly the causes the page names', () => {
    expect([...UNAVAILABLE_CODES].sort()).toEqual(['held-back', 'held-back-no-service', 'held-off', 'held-off-no-service', 'no-app', 'no-service', 'secondary-host'])
  })

  test.each(['de', 'en'] as const)('%s: every reason code has a text, and the section has a heading', (locale) => {
    for (const code of UNAVAILABLE_CODES) expect(cat[locale][`settings.modules.unavailable.reason.${code}`], `${locale} ${code}`).toMatch(/\S/)
    expect(cat[locale]['settings.modules.unavailable.title']).toMatch(/\S/)
  })

  // The catalogue row's name is the raw module key; the page shows a product name from the catalogue instead.
  test.each(['de', 'en'] as const)('%s: finance and handover have a module name of their own', (locale) => {
    for (const id of ['finance', 'handover']) expect(cat[locale][`module.label.${id}`], `${locale} ${id}`).toMatch(/\S/)
  })
})
