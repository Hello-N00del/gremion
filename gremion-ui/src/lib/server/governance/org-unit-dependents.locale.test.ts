// @vitest-environment node
//
// fu22-english-complete: the committee-delete refusal speaks one language, whole: the sentence, every
// count noun (singular and plural) and the 503 text with the name of what could not be checked.
import { describe, expect, it } from 'vitest'
import { paraglideMiddleware } from '$lib/i18n/paraglide/server.js'
import { defineCustomServerStrategy } from '$lib/i18n/paraglide/runtime.js'
import { GREMION_STRATEGY, type Locale } from '$lib/i18n/locale'
import { describeCheckUnavailable, describeOrgUnitDependents, orgUnitStillReferenced, type OrgUnitDependents } from './org-unit-dependents'

const localeOf = new WeakMap<Request, Locale>()
defineCustomServerStrategy(GREMION_STRATEGY, { getLocale: (request) => (request ? localeOf.get(request) : undefined) })
async function inLocale<T>(locale: Locale, run: () => T): Promise<T> {
  const probe = new Request('http://localhost/')
  localeOf.set(probe, locale)
  let out!: T
  await paraglideMiddleware(probe, () => {
    out = run()
    return new Response(null)
  })
  return out
}

const ONE: OrgUnitDependents = { members: 1, children: 1, elections: 1, protocols: 1, resolutions: 1, caucuses: 1, offices: 1, boards: 1, events: 1, finance: 1 }
const MANY: OrgUnitDependents = { members: 2, children: 2, elections: 2, protocols: 2, resolutions: 2, caucuses: 2, offices: 2, boards: 2, events: 2, finance: 2 }
const GERMAN = /Gremium|Mitglied|Untergruppe|Wahl|Protokoll|Beschl|Fraktion|Amt|Ämter|Tafel|Termin|Buchung|Daten|konnten|geprüft|löschen|gelöscht|Modul|später|Bitte/

describe('the committee-delete refusal', () => {
  it.each([
    ['singular', ONE],
    ['plural', MANY],
  ] as const)('en %s: one language, every dependent named', async (_name, deps) => {
    const text = await inLocale('en', () => describeOrgUnitDependents(deps))
    expect(text).toMatch(/^The committee cannot be deleted while data still depends on it: .+\.$/)
    expect(text).not.toMatch(GERMAN)
    // every one of the ten kinds is named: ten parts, nine separators
    expect(text!.split(', ')).toHaveLength(10)
  })

  it('de plural: German throughout', async () => {
    const text = await inLocale('de', () => describeOrgUnitDependents(MANY))
    expect(text).toMatch(/^Das Gremium kann nicht gelöscht werden, solange noch Daten daran hängen: 2 Mitglieder, 2 Untergruppen/)
    expect(text).not.toMatch(/\b(members|elections|resolutions|committee)\b/)
  })

  it('nothing left: no text', async () => {
    const none = Object.fromEntries(Object.keys(ONE).map((k) => [k, 0])) as unknown as OrgUnitDependents
    expect(await inLocale('en', () => describeOrgUnitDependents(none))).toBeNull()
  })

  it.each(['boards', 'events', 'finance'])('503 text names %s in the language of the request', async (what) => {
    const en = await inLocale('en', () => describeCheckUnavailable(what))
    expect(en).toMatch(/^The committee was not deleted: .+ could not be checked/)
    expect(en).not.toMatch(GERMAN)
    const de = await inLocale('de', () => describeCheckUnavailable(what))
    expect(de).toMatch(/^Das Gremium wurde nicht gelöscht: /)
    expect(de).not.toMatch(/\b(boards|events|finance data|committee)\b/)
  })

  it('the foreign-key refusal follows the language', async () => {
    expect(await inLocale('en', () => orgUnitStillReferenced())).not.toMatch(GERMAN)
    expect(await inLocale('de', () => orgUnitStillReferenced())).toMatch(/^Das Gremium/)
  })
})
