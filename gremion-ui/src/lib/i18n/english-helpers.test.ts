// @vitest-environment node
//
// fu22-english-complete (review round 2): the small helpers that put words in front of a person (a count label, a fallback
// name, a day separator word, an upstream refusal) speak the language of the request, both ways, and no German word
// is left in the English text.
import { describe, expect, it } from 'vitest'
import { paraglideMiddleware } from '$lib/i18n/paraglide/server.js'
import { defineCustomServerStrategy } from '$lib/i18n/paraglide/runtime.js'
import { GREMION_STRATEGY, type Locale } from '$lib/i18n/locale'
import { assignedToYouCount, cardCount, stackCount } from '$lib/components/board/count'
import { voteCount } from '$lib/components/polls/count'
import { fallbackSenderName } from '$lib/components/messaging/sender-label'
import { describeUpstreamFailure, nameTaken } from '$lib/server/files/upstream-failure'
import { unitFolderFixed, unitFolderKept } from '$lib/server/files/unit-folders'
import { loginRefusedDetail, loginRefusedWarning } from '$lib/server/content/channels/smtp-outcome'
import { containsGerman } from './german-words.testkit'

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

const upstream = (status: number): Error => new Error(`Nextcloud PROPFIND /remote.php/dav/x → ${status}: gone`)

describe('count labels follow the language', () => {
  it('de', async () => {
    expect(await inLocale('de', () => [cardCount(1), cardCount(3), stackCount(1), stackCount(2), assignedToYouCount(4), voteCount(1), voteCount(0)])).toEqual([
      '1 Karte', '3 Karten', '1 Stack', '2 Stacks', '4 dir zugewiesen', '1 Stimme', '0 Stimmen',
    ])
  })
  it('en', async () => {
    const out = await inLocale('en', () => [cardCount(1), cardCount(3), stackCount(1), stackCount(2), assignedToYouCount(4), voteCount(1), voteCount(0)])
    expect(out).toEqual(['1 card', '3 cards', '1 stack', '2 stacks', '4 assigned to you', '1 vote', '0 votes'])
  })
})

describe('the fallback name of a sender with no readable id', () => {
  it('is Unbekannt in German and Unknown in English', async () => {
    expect(await inLocale('de', () => fallbackSenderName('@:server'))).toBe('Unbekannt')
    expect(await inLocale('en', () => fallbackSenderName('@:server'))).toBe('Unknown')
  })
})

describe('what the files API tells a person', () => {
  it('en: every refusal is English, the same set in German is German', async () => {
    const en = await inLocale('en', () => [
      describeUpstreamFailure(upstream(404), 't').message,
      describeUpstreamFailure(upstream(403), 't').message,
      describeUpstreamFailure(new Error('network'), 't').message,
      nameTaken(),
      unitFolderFixed(),
      unitFolderKept(),
    ])
    for (const text of en) expect(containsGerman(text), text).toBe(false)
    const de = await inLocale('de', () => [describeUpstreamFailure(upstream(404), 't').message, describeUpstreamFailure(new Error('network'), 't').message])
    expect(de).toEqual(['Nicht gefunden.', 'Der Dokumentenspeicher ist gerade nicht erreichbar.'])
  })
})

describe('the words a person reads when a newsletter send is stopped by a refused SMTP login', () => {
  it('de and en, and the English text holds no German', async () => {
    expect(await inLocale('de', () => loginRefusedDetail())).toBe('SMTP-Anmeldung abgelehnt')
    expect(await inLocale('de', () => loginRefusedWarning())).toContain('Der Mailserver hat die Anmeldung abgelehnt')
    const en = await inLocale('en', () => [loginRefusedDetail(), loginRefusedWarning()])
    expect(en[0]).toBe('SMTP login refused')
    for (const text of en) expect(containsGerman(text), text).toBe(false)
  })
})
