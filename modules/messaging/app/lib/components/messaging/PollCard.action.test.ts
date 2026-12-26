// The card of a date poll whose winning date is entered into the calendar: what it says will happen, what
// happened or why nothing was entered, the link to the calendar, and when it asks again.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/svelte'
import { tick } from 'svelte'
import type { PollInfo } from '../../server/messages/polls/poll-events'
import type { PollActionState, PollResult } from '../../server/messages/polls/poll-tally'
import PollCard from './PollCard.svelte'

const pageState = vi.hoisted(() => ({ data: {} as { nav?: unknown[] } }))
vi.mock('$app/state', () => ({ page: pageState }))
vi.mock('$app/environment', () => ({ browser: true, building: false, dev: true, version: 'test' }))
vi.mock('svelte-sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const WHEN = 'Di., 12.01.2027, 18:00 bis 19:00 Uhr'
const POLL: PollInfo = {
  question: 'Wann tagen wir?',
  answers: [{ id: '1', text: WHEN }, { id: '2', text: 'Do., 14.01.2027, 18:00 bis 19:00 Uhr' }],
  maxSelections: 2,
  hidden: false,
}
const NAV = [{ kind: 'section', label: 'Arbeitsbereich', children: [{ kind: 'item', href: '/calendar', label: 'Kalender', icon: 'calendar' }] }]
const ENTERED: PollActionState = { kind: 'meeting', outcome: 'entered', answerId: '1', day: '2027-01-12' }
const WILL = "Nach dem Ende trägt Gremion den Termin 'Haushaltsrunde' in den Kalender ein. Bei Gleichstand gilt der frühere Termin. Es müssen mindestens 2 Personen abstimmen."
const DOING = "Gremion trägt den Termin 'Haushaltsrunde' noch in den Kalender ein. Klappt das nicht gleich, wird es nachgeholt."
const NOTHING = 'Es wurde nichts eingetragen.'
const GERMAN_TIME = 'Die Termine stehen in deutscher Zeit.'
const CHOSEN = `Gewählt wurde ${WHEN}.`
const LOOK = 'Sieh im Kalender nach und trage den Termin von Hand ein, falls er fehlt.'
const OFF = 'Der Kalender war ausgeschaltet. Sieh nach dem Einschalten im Kalender nach und trage den Termin von Hand ein, falls er fehlt.'
const ROOM_GONE = 'Der Raum gehörte nicht mehr zum Gremium.'
const LINK = 'Im Kalender ansehen'

const result = (action: PollActionState | undefined, ended = false): PollResult => ({
  answers: POLL.answers.map(({ id }) => ({ id, votes: 1 })),
  voters: 1,
  mine: [],
  ended,
  hidden: false,
  canEnd: false,
  ...(action ? { action } : {}),
})

function serve(next: () => PollResult) {
  const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ success: true, data: next() }) }))
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

async function settle() {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve()
    await tick()
  }
}

async function mount(action: PollActionState | undefined, { ended = false, readonly = false } = {}) {
  serve(() => result(action, ended))
  const utils = render(PollCard, { props: { roomId: '!vorstand:matrix.test', eventId: '$poll:matrix.test', poll: POLL, readonly, refresh: 0 } })
  await settle()
  return utils
}

const line = (container: HTMLElement) => container.querySelector('.poll-action')?.textContent?.replace(/\s+/g, ' ').trim() ?? null
const link = (container: HTMLElement) => container.querySelector<HTMLAnchorElement>('a')

beforeEach(() => {
  document.documentElement.lang = 'de'
  vi.stubEnv('TZ', 'Europe/Berlin')
  pageState.data = { nav: NAV }
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  document.documentElement.lang = ''
})

describe('poll card: a date poll that will enter its result', () => {
  it('says nothing for a plain poll', async () => {
    const { container } = await mount(undefined)

    expect(line(container)).toBeNull()
    expect(link(container)).toBeNull()
  })

  it('says before anybody votes what will happen, and gives that with the question', async () => {
    const { container } = await mount({ kind: 'meeting', title: 'Haushaltsrunde' })

    expect(line(container)).toBe(WILL)
    const described = container.querySelector('fieldset')!.getAttribute('aria-describedby')!
    expect(document.getElementById(described)?.textContent?.trim()).toBe(WILL)
    expect(link(container)).toBeNull()
  })

  it('does not promise an entry once the title is gone', async () => {
    const { container } = await mount({ kind: 'meeting', title: '' })

    expect(line(container)).toBe('Nach dem Ende steht hier, ob ein Termin in den Kalender eingetragen wurde.')
  })

  it('says after the end that the entry is still to come', async () => {
    const { container } = await mount({ kind: 'meeting', title: 'Haushaltsrunde' }, { ended: true })

    expect(line(container)).toBe(DOING)
  })

  it('promises nothing in an archived room', async () => {
    const { container } = await mount({ kind: 'meeting', title: 'Haushaltsrunde' }, { readonly: true })

    expect(line(container)).toBe('Solange der Raum archiviert ist, wird kein Termin eingetragen.')
  })

  // The answers of such a poll are German time, the end below them is the viewer's own.
  it.each<[string, PollActionState]>([
    ['while it runs', { kind: 'meeting', title: 'Haushaltsrunde' }],
    ['once it is done', ENTERED],
  ])('says that the dates are in German time where the clock of the viewer differs, %s', async (_what, action) => {
    vi.stubEnv('TZ', 'America/New_York')
    const { container } = await mount(action)

    const described = container.querySelector('fieldset')!.getAttribute('aria-describedby')!.split(' ')
    expect(described.map((id) => document.getElementById(id)?.textContent?.trim())).toContain(GERMAN_TIME)
  })

  it.each<[string, string, PollActionState | undefined]>([
    ['a viewer on the German clock', 'Europe/Vienna', { kind: 'meeting', title: 'Haushaltsrunde' }],
    ['a plain poll', 'America/New_York', undefined],
  ])('says nothing about German time to %s', async (_what, zone, action) => {
    vi.stubEnv('TZ', zone)
    const { container } = await mount(action)

    expect(container.textContent).not.toContain(GERMAN_TIME)
  })

  it('says nothing about a kind it does not know', async () => {
    const { container } = await mount({ kind: 'task', title: 'Plakate drucken' })

    expect(line(container)).toBeNull()
  })
})

describe('poll card: a date poll that is done', () => {
  it('says which date was entered and links to that day of the calendar', async () => {
    const { container } = await mount(ENTERED, { ended: true })

    expect(line(container)).toBe(`Der Termin am ${WHEN} wurde in den Kalender eingetragen. ${LINK}`)
    expect([link(container)!.textContent, link(container)!.getAttribute('href')]).toEqual([LINK, '/calendar?date=2027-01-12'])
  })

  it.each<[string, unknown[] | undefined]>([
    ['the navigation has no calendar', [{ kind: 'item', href: '/messages', label: 'Chat', icon: 'chat' }]],
    ['there is no navigation', undefined],
  ])('gives no link where %s', async (_what, nav) => {
    pageState.data = { nav }
    const { container } = await mount(ENTERED, { ended: true })

    expect(line(container)).toBe(`Der Termin am ${WHEN} wurde in den Kalender eingetragen.`)
    expect(link(container)).toBeNull()
  })

  it.each<[NonNullable<PollActionState['outcome']>, string | undefined, string]>([
    ['too_few', undefined, `Es haben weniger als 2 Personen abgestimmt. ${NOTHING}`],
    ['past', '1', `Der gewählte Termin (${WHEN}) lag schon in der Vergangenheit. ${NOTHING}`],
    ['failed', '1', `Gewählt wurde ${WHEN}. Der Termin konnte nicht eingetragen werden. Sieh im Kalender nach und trage ihn falls nötig von Hand ein.`],
    ['not_entered', '1', `Gewählt wurde ${WHEN}. Der Termin wurde nicht eingetragen. Trage ihn bitte von Hand in den Kalender ein.`],
    ['not_entered', undefined, NOTHING],
    ['room_gone', undefined, `${ROOM_GONE} ${NOTHING}`],
    ['no_result', undefined, `Das Ergebnis ließ sich nicht lesen. ${NOTHING}`],
    ['poll_gone', undefined, NOTHING],
  ])('says why nothing was entered: %s, answer %s', async (outcome, answerId, expected) => {
    const { container } = await mount({ kind: 'meeting', outcome, ...(answerId ? { answerId } : {}) }, { ended: true })

    expect(line(container)).toBe(expected)
    expect(link(container)).toBeNull()
  })

  // A winning answer is kept before anything is written, so with one the event may stand in the calendar: a
  // create whose answer was lost, followed by a switch that was turned off or a room that left the committee.
  it.each<[NonNullable<PollActionState['outcome']>, string, string]>([
    ['module_off', '1', `${CHOSEN} ${OFF}`],
    ['room_gone', '1', `${ROOM_GONE} ${CHOSEN} ${LOOK}`],
    ['poll_gone', '1', `${CHOSEN} ${LOOK}`],
    // the message no longer has that answer: no date to name, and still no claim
    ['module_off', '9', OFF],
    ['room_gone', '9', `${ROOM_GONE} ${LOOK}`],
    ['failed', '9', LOOK],
  ])('asks to look where the date may be in the calendar: %s, answer %s', async (outcome, answerId, expected) => {
    const { container } = await mount({ kind: 'meeting', outcome, answerId }, { ended: true })

    expect(line(container)).toBe(expected)
    expect(link(container)).toBeNull()
  })

  it.each<[NonNullable<PollActionState['outcome']>, string]>([
    ['module_off', `${WHEN} was chosen. The calendar was switched off. Look once it is on again, and enter the date by hand if it is missing.`],
    ['room_gone', `The room no longer belonged to the committee. ${WHEN} was chosen. Look in the calendar, and enter the date by hand if it is missing.`],
  ])('asks to look in English too: %s', async (outcome, expected) => {
    document.documentElement.lang = 'en'
    const { container } = await mount({ kind: 'meeting', outcome, answerId: '1' }, { ended: true })

    expect(line(container)).toBe(expected)
  })

  it('speaks English on an English page', async () => {
    document.documentElement.lang = 'en'
    const { container } = await mount(ENTERED, { ended: true })

    expect(line(container)).toBe(`The date ${WHEN} was entered into the calendar. Open in the calendar`)
  })
})

describe('poll card: asking again for what happened', () => {
  const waiting = () => result({ kind: 'meeting', title: 'Haushaltsrunde' }, true)
  async function watch(next: () => PollResult, readonly = false) {
    vi.useFakeTimers()
    const fetchMock = serve(next)
    const utils = render(PollCard, { props: { roomId: '!r:matrix.test', eventId: '$p:matrix.test', poll: POLL, readonly, refresh: 0 } })
    await settle()
    return { ...utils, fetchMock }
  }
  async function after(ms: number) {
    await vi.advanceTimersByTimeAsync(ms)
    await settle()
  }

  it('asks each minute while the entry is still to come, and stops once it is known', async () => {
    let answer = waiting()
    const { fetchMock, container } = await watch(() => answer)

    await after(59_999)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await after(1)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    answer = result(ENTERED, true)
    await after(60_000)
    expect(line(container)).toContain('wurde in den Kalender eingetragen')
    await after(600_000)

    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('stops asking after ten minutes', async () => {
    const { fetchMock } = await watch(waiting)

    await after(3_600_000)

    expect(fetchMock).toHaveBeenCalledTimes(11)
  })

  it.each<[string, () => PollResult, boolean]>([
    ['a poll that is still open', () => result({ kind: 'meeting', title: 'Haushaltsrunde' }), false],
    ['a plain poll that has ended', () => result(undefined, true), false],
    ['an archived room', waiting, true],
  ])('does not ask again for %s', async (_what, next, readonly) => {
    const { fetchMock } = await watch(next, readonly)

    await after(600_000)

    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
