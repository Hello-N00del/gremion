/**
 * The poll card in the /messages timeline, in real Chromium (Vitest browser mode, the harness of
 * messages-page-position.browser.test.ts): long answers and many long names fit the width, the rows are
 * large enough to tap, a vote can be given with the keyboard alone, the question before the end opens where it
 * can be seen, a second click on the same place sends nothing, and a card that grows when its result arrives
 * leaves the message being read where it is.
 */
import '$lib/../app.css'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, render } from '@testing-library/svelte'
import { page as vpage, userEvent } from 'vitest/browser'
import { readable } from 'svelte/store'
import { roomStore, selectedRoomId, syncStatus } from '$lib/stores/matrix'
import type { MatrixMessage } from '$lib/stores/matrix'
import type { PollInfo } from '$lib/server/messages/polls/poll-events'
import type { PollResult } from '$lib/server/messages/polls/poll-tally'

vi.mock('$app/stores', () => ({
  page: readable({ data: { session: { user: { id: 'user-1', roles: ['member'] } }, brand: null } }),
}))
vi.mock('$app/state', () => ({
  page: { url: new URL('http://localhost/messages'), data: { brand: null } },
}))
vi.mock('$app/navigation', () => ({
  invalidate: () => Promise.resolve(),
  invalidateAll: () => Promise.resolve(),
  goto: () => Promise.resolve(),
  replaceState: () => {},
  pushState: () => {},
  beforeNavigate: () => {},
  afterNavigate: () => {},
  onNavigate: () => {},
}))

class FakeEventSource {
  static instances: FakeEventSource[] = []
  onopen: (() => void) | null = null
  onerror: (() => void) | null = null
  onmessage: ((e: MessageEvent) => void) | null = null
  constructor() { FakeEventSource.instances.push(this) }
  addEventListener() {}
  close() {}
}

import Page from './+page.svelte'

const ROOM = { roomId: '!vorstand:matrix.test', name: 'Vorstand', unreadCount: 0, lastMessageTs: 0, archived: false }
const BASE = Date.UTC(2026, 0, 15, 8, 0)
const SENTENCE = 'Die Sitzung beginnt um achtzehn Uhr im Raum neben der Bibliothek. '

/** Message number n; the texts differ in length, so rows differ in height. */
function msg(n: number, poll?: PollInfo): MatrixMessage {
  return {
    eventId: `$m${n}:matrix.test`,
    sender: '@zwei:matrix.test',
    senderDisplayName: 'Testperson Zwei',
    type: poll ? 'org.matrix.msc3381.poll.start' : 'm.text',
    body: poll ? poll.question : `Beitrag ${n}. ${SENTENCE.repeat(n % 5)}`,
    ts: BASE + n * 60_000,
    ...(poll ? { poll } : {}),
  }
}
const range = (first: number, last: number) => Array.from({ length: last - first + 1 }, (_, i) => msg(first + i))

/** An answer of the full length, with one word that is longer than a phone is wide. */
const longAnswer = (i: number) =>
  `${i + 1}. Donnerstagnachmittagsondersitzungsterminvorschlagsabstimmungsgrundlage ${SENTENCE.repeat(3)}`.slice(0, 200)
const longName = (i: number) => `Maximiliane-Alexandra Theodora Freifrau von Bergmannhohensteinlindenaufeldkirchenschwarzenbergerthal ${i + 1}`

function pollOf(count: number, extra: Partial<PollInfo> = {}, text = longAnswer): PollInfo {
  return {
    question: `Wann treffen wir uns? ${SENTENCE.repeat(2)}`,
    answers: Array.from({ length: count }, (_, i) => ({ id: String(i + 1), text: text(i) })),
    maxSelections: 1,
    hidden: false,
    ...extra,
  }
}
function resultOf(poll: PollInfo, extra: Partial<PollResult> = {}): PollResult {
  return {
    answers: poll.answers.map(({ id }, i) => ({ id, votes: i === 0 ? 30 : 0 })),
    voters: 30,
    mine: [],
    ended: false,
    hidden: false,
    canEnd: true,
    ...extra,
  }
}

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
async function settle(rounds = 4) {
  for (let i = 0; i < rounds; i++) await nextFrame()
}

type Written = { url: string; body: unknown }

/** Renders the page at a viewport width, opens the room and delivers the messages. */
async function mount(width: number, events: MatrixMessage[], result: (eventId: string, written: Written[]) => Promise<PollResult>, height = 600) {
  await vpage.viewport(width, 800)
  const written: Written[] = []
  vi.stubGlobal('EventSource', FakeEventSource)
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/messages/rooms') return { ok: true, json: async () => ({ success: true, data: [ROOM] }) }
      const poll = /\/polls\/([^/]+)(\/vote|\/end)?$/.exec(url)
      if (poll) {
        if (init?.method) written.push({ url, body: init.body ? JSON.parse(init.body as string) : null })
        const data = await result(decodeURIComponent(poll[1]!), written)
        return { ok: true, json: async () => ({ success: true, data }) }
      }
      return { ok: true, json: async () => ({ success: true, data: { messages: [] } }) }
    }),
  )
  document.body.style.margin = '0'
  const host = document.createElement('div')
  host.style.height = `${height}px`
  host.style.display = 'flex'
  host.style.flexDirection = 'column'
  document.body.appendChild(host)
  render(Page, { target: host })
  let body: HTMLElement | null = null
  for (let i = 0; i < 80 && !(body && FakeEventSource.instances.at(-1)?.onmessage); i++) {
    await nextFrame()
    body = host.querySelector<HTMLElement>('.chat-body')
    // a wide viewport selects the first room by itself; the phone shows the list first
    const open = [...host.querySelectorAll<HTMLElement>('.room-list button')].find((b) => b.textContent?.includes(ROOM.name))
    if (!body && open && width < 768) open.click()
  }
  if (!body) throw new Error('the conversation never rendered')
  FakeEventSource.instances.at(-1)!.onopen?.()
  FakeEventSource.instances.at(-1)!.onmessage!({
    data: JSON.stringify({ nextBatch: 's1', rooms: [{ roomId: ROOM.roomId, events, unreadCount: 0 }] }),
  } as MessageEvent)
  await settle()
  return { host, body, written }
}

/** An update of the poll arrives in the stream, and the wait before the card asks again is over. */
async function pollUpdate(eventId: string) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  FakeEventSource.instances.at(-1)!.onmessage!({
    data: JSON.stringify({ nextBatch: 's2', rooms: [{ roomId: ROOM.roomId, events: [], unreadCount: 0, pollUpdates: [eventId] }] }),
  } as MessageEvent)
  await nextFrame()
  vi.advanceTimersByTime(2500)
  vi.useRealTimers()
  await settle()
}

/** Removes the page, for the next one in the same test. */
function clear() {
  cleanup()
  document.body.innerHTML = ''
  FakeEventSource.instances = []
  roomStore.set({})
  selectedRoomId.set(null)
}

/** Every element of the card lies within its width, and nothing scrolls sideways. */
function expectNoSidewaysScroll(body: HTMLElement, width: number) {
  const card = body.querySelector<HTMLElement>('.poll')!
  const edge = card.getBoundingClientRect()
  expect(edge.right).toBeLessThanOrEqual(width)
  expect(body.scrollWidth).toBeLessThanOrEqual(body.clientWidth)
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width)
  const outside = [...card.querySelectorAll<HTMLElement>('*')].filter((el) => {
    const box = el.getBoundingClientRect()
    return box.width > 0 && (box.right > edge.right + 0.5 || box.left < edge.left - 0.5)
  })
  expect(outside.map((el) => el.className || el.tagName)).toEqual([])
}

const heights = (body: HTMLElement, selector: string) =>
  [...body.querySelectorAll<HTMLElement>(selector)].map((el) => el.getBoundingClientRect().height)

/** Tabs forward until the focus is on an element of this kind. */
async function tabTo(matches: (el: Element) => boolean) {
  for (let i = 0; i < 60; i++) {
    await userEvent.tab()
    if (document.activeElement && matches(document.activeElement)) return
  }
  throw new Error('not reached with the Tab key')
}
const named = (name: string) => (el: Element) => el.tagName === 'BUTTON' && el.textContent?.trim() === name

beforeEach(() => {
  document.documentElement.lang = 'de'
})
afterEach(() => {
  clear()
  vi.unstubAllGlobals()
  syncStatus.set('connecting')
  document.documentElement.lang = ''
})

describe.each([375, 1024])('poll card at %i px', (width) => {
  test('with twenty long answers does not scroll sideways and has rows to tap', async () => {
    const poll = pollOf(20)
    const { body } = await mount(width, [msg(1, poll)], async () => resultOf(poll))

    expect(body.querySelectorAll('.poll input')).toHaveLength(20)
    expectNoSidewaysScroll(body, width)
    expect(Math.min(...heights(body, '.poll-choice'))).toBeGreaterThanOrEqual(44)
    expect(Math.min(...heights(body, '.poll button'))).toBeGreaterThanOrEqual(44)
  })

  test('with thirty long names under one answer does not scroll sideways', async () => {
    const poll = pollOf(2, { showVoters: true }, (i) => (i === 0 ? 'Montag' : 'Dienstag'))
    const names = Array.from({ length: 30 }, (_, i) => longName(i))
    const { body } = await mount(width, [msg(1, poll)], async () =>
      resultOf(poll, {
        answers: [
          { id: '1', votes: 30, names, unnamed: 0 },
          { id: '2', votes: 0, names: [], unnamed: 0 },
        ],
      }),
    )

    expect(body.querySelector('.poll-names')!.textContent).toBe(names.join(', '))
    expectNoSidewaysScroll(body, width)
  })

  test('takes one answer with Tab, the arrow keys and Enter', async () => {
    const poll = pollOf(3, {}, (i) => ['Montag', 'Dienstag', 'Mittwoch'][i]!)
    const { written } = await mount(width, [msg(1, poll)], async () => resultOf(poll))

    await tabTo((el) => el.matches('.poll input[type="radio"]'))
    await userEvent.keyboard('{ArrowDown}')
    await tabTo(named('Abstimmen'))
    await userEvent.keyboard('{Enter}')
    await settle()

    expect(written.map((w) => w.body)).toEqual([{ answers: ['2'] }])
  })

  test('takes several answers with Tab and Space', async () => {
    const poll = pollOf(3, { maxSelections: 3 }, (i) => ['Montag', 'Dienstag', 'Mittwoch'][i]!)
    const { written } = await mount(width, [msg(1, poll)], async () => resultOf(poll))

    await tabTo((el) => el.matches('.poll input[type="checkbox"]'))
    await userEvent.keyboard(' ')
    await userEvent.tab()
    await userEvent.tab()
    await userEvent.keyboard(' ')
    await tabTo(named('Abstimmen'))
    await userEvent.keyboard(' ')
    await settle()

    expect(written.map((w) => w.body)).toEqual([{ answers: ['1', '3'] }])
  })
})

describe.each([320, 375, 1280])('poll card at %i px, a second click on the same place', (width) => {
  const LABELS = {
    de: { vote: 'Abstimmen', change: 'Stimme ändern', withdraw: 'Stimme zurückziehen', confirm: 'Umfrage beenden', retry: 'Erneut versuchen' },
    en: { vote: 'Vote', change: 'Change vote', withdraw: 'Withdraw vote', confirm: 'End poll', retry: 'Try again' },
  }
  /** `ask` opens the question before the end, `keep` closes it again, `confirm` ends the poll, `retry` loads again. */
  type Press = 'vote' | 'change' | 'withdraw' | 'ask' | 'keep' | 'confirm' | 'retry'
  interface Case {
    what: Press
    canEnd: boolean
    /** The counted vote. */
    mine: string[]
    /** A choice that is made and not sent. */
    choose?: boolean
    /** The result on the card could not be asked for again, and the card says so. */
    stale?: boolean
    /** The names of the people who chose an answer are shown: one line under one answer moves with the vote. */
    names?: boolean
    /** Where the poll stands: as the last message, with messages below it, or in a conversation of its own. */
    place: Place
  }
  type Place = 'last' | 'middle' | 'alone'

  /** The conversation with the poll in view, then one click on a button. */
  async function press(lang: 'de' | 'en', { what, canEnd, mine, choose, stale, names, place }: Case) {
    document.documentElement.lang = lang
    // alone: short enough that nothing scrolls
    const alone = place === 'alone'
    const extra: Partial<PollInfo> = { ...(names ? { showVoters: true } : {}), ...(alone ? { question: 'Wann?' } : {}) }
    const poll = pollOf(alone ? 2 : 3, extra, (i) => ['Montag', 'Dienstag', 'Mittwoch'][i]!)
    const events = [...(alone ? [] : range(1, 20)), msg(21, poll), ...(place === 'middle' ? range(22, 40) : [])]
    let offline = false
    let reachable = false
    const { body, written } = await mount(width, events, async (_, sent) => {
      if (offline && !reachable) throw new Error('offline')
      const last = sent.at(-1)?.body as { answers: string[] } | null | undefined
      const now = last?.answers ?? mine
      const result = resultOf(poll, { mine: now, canEnd, ended: last === null })
      if (!names) return result
      // what a second load brings can be longer than what is on the card: a name under every answer
      if (what === 'retry') {
        const named = reachable ? ['Alex', 'Kim', 'Robin'] : []
        return { ...result, answers: result.answers.map((answer, i) => ({ ...answer, names: named.slice(i, i + 1), unnamed: 0 })) }
      }
      // the second answer has a name from the start, the first one only while it is the own choice
      const named = (id: string) => [...(id === '2' ? ['Kim'] : []), ...(now.includes(id) ? ['Alex'] : [])]
      return { ...result, answers: result.answers.map((answer) => ({ ...answer, names: named(answer.id), unnamed: 0 })) }
    })
    const card = body.querySelector<HTMLElement>('.poll')!
    if (stale) {
      offline = true
      await pollUpdate(events.find((event) => event.poll)!.eventId)
      if (!card.querySelector('[role="status"]')) throw new Error('the card does not say that the load failed')
    }
    const inView = async () => {
      if (place !== 'middle') body.scrollTop = body.scrollHeight
      else card.scrollIntoView({ block: 'center' })
      await settle(1)
    }
    await inView()
    if (choose || what === 'vote' || what === 'change') {
      card.querySelectorAll<HTMLInputElement>('input')[1]!.click()
      await settle(1)
      await inView()
    }
    if (what === 'keep' || what === 'confirm') {
      card.querySelector<HTMLButtonElement>('[data-poll="end"]')!.click()
      await settle(1)
    }
    reachable = true
    const button =
      what === 'ask'
        ? card.querySelector<HTMLButtonElement>('[data-poll="end"]')!
        : what === 'keep'
          ? card.querySelector<HTMLButtonElement>('[data-poll="keep"]')!
          : [...card.querySelectorAll<HTMLButtonElement>('button:not([data-poll="end"])')].findLast(
              (b) => b.textContent?.trim() === LABELS[lang][what],
            )!
    if (what === 'retry') button.scrollIntoView({ block: 'nearest' })
    const points = pointsOf(button)
    const row = () => card.querySelector('.poll-controls button')?.getBoundingClientRect().top
    const before = row()
    button.click()
    await settle(2)
    const after = row()
    // the end takes the row away
    const moved = before !== undefined && after !== undefined ? after - before : 0
    return { written, points, moved }
  }

  /** The corners, the edges and the middle of a button. */
  function pointsOf(button: HTMLElement) {
    const box = button.getBoundingClientRect()
    return [0.08, 0.5, 0.92].flatMap((down) =>
      [0.05, 0.5, 0.95].map((along) => [box.left + box.width * along, box.top + box.height * down] as const),
    )
  }

  const at = ([x, y]: readonly [number, number]) => document.elementFromPoint(x, y)?.closest('button') ?? null
  /** A button that sends a request when clicked: the one that opens and closes the question does not. */
  const sends = (b: HTMLButtonElement | null) =>
    b !== null && b.getAttribute('aria-disabled') !== 'true' && !b.matches('[data-poll]')

  const CASES: Omit<Case, 'place'>[] = [
    { what: 'vote', canEnd: false, mine: [] },
    { what: 'vote', canEnd: true, mine: [] },
    { what: 'change', canEnd: false, mine: ['1'] },
    { what: 'change', canEnd: true, mine: ['1'] },
    { what: 'change', canEnd: false, mine: ['1'], names: true },
    { what: 'change', canEnd: true, mine: ['1'], names: true },
    { what: 'withdraw', canEnd: false, mine: ['1'] },
    { what: 'withdraw', canEnd: true, mine: ['1'] },
    ...([false, true] as const).flatMap((canEnd) => [
      { what: 'vote' as const, canEnd, mine: [], stale: true },
      { what: 'change' as const, canEnd, mine: ['1'], stale: true },
      { what: 'withdraw' as const, canEnd, mine: ['1'], stale: true },
      { what: 'retry' as const, canEnd, mine: ['1'], stale: true },
      { what: 'retry' as const, canEnd, mine: ['1'], stale: true, names: true },
    ]),
    ...(['ask', 'keep', 'confirm'] as const).flatMap((what) => [
      { what, canEnd: true, mine: [] },
      { what, canEnd: true, mine: [], choose: true },
      { what, canEnd: true, mine: ['1'] },
      { what, canEnd: true, mine: ['1'], choose: true },
    ]),
  ]

  test.each([
    ['de', 'last'],
    ['de', 'middle'],
    ['de', 'alone'],
    ['en', 'last'],
    ['en', 'middle'],
    ['en', 'alone'],
  ] as const)('finds no button that sends anything (%s, poll %s)', { timeout: 60_000 }, async (lang, place) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const found: string[] = []
    // on its own nothing scrolls, so only a card that changes its height is of interest
    for (const one of place === 'alone' ? CASES.filter(({ stale, names }) => stale || names) : CASES) {
      const { points, moved } = await press(lang, { ...one, place })
      const name = `${one.what} end=${one.canEnd} mine=${one.mine.join()} chosen=${!!one.choose} stale=${!!one.stale} names=${!!one.names}`
      for (const b of points.map(at).filter(sends)) found.push(`${name}: ${b!.textContent?.trim()}`)
      // Two things may move the buttons down: a row that is one line shorter without "Withdraw", and longer
      // names that "Try again" brings into a conversation too short to scroll.
      const still = one.what !== 'withdraw' && !(one.what === 'retry' && place === 'alone')
      if (still && Math.abs(moved) > 1) found.push(`${name}: moved by ${moved}`)
      clear()
    }
    expect([...new Set(found)]).toEqual([])
  })

  test.each(['de', 'en'] as const)('finds none where "try again" was, after the poll has loaded (%s)', async (lang) => {
    document.documentElement.lang = lang
    const poll = pollOf(3, {}, (i) => ['Montag', 'Dienstag', 'Mittwoch'][i]!)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const found: string[] = []
    for (const [canEnd, mine] of [[false, []], [true, []], [false, ['1']], [true, ['1']]] as const) {
      let loads = 0
      const { body } = await mount(width, [...range(1, 20), msg(21, poll)], async () => {
        if (++loads === 1) throw new Error('offline')
        return resultOf(poll, { mine: [...mine], canEnd })
      })
      body.scrollTop = body.scrollHeight
      await settle()
      const retry = body.querySelector<HTMLButtonElement>('.poll [role="status"] button')!
      // it stands at the top of the card, which with wider text is above the view at the end of the conversation
      retry.scrollIntoView({ block: 'nearest' })
      await settle(1)
      const points = pointsOf(retry)
      // a person can press only what is in view: each of the points is on the button before the click
      expect(points.map((point) => at(point) === retry)).toEqual(points.map(() => true))
      retry.click()
      await settle()
      for (const b of points.map(at).filter(sends)) found.push(`end=${canEnd} mine=${mine.join()}: ${b!.textContent?.trim()}`)
      clear()
    }
    expect([...new Set(found)]).toEqual([])
  })

  test.each([
    ['de', 'vote', []],
    ['de', 'change', ['1']],
    ['en', 'vote', []],
    ['en', 'change', ['1']],
  ] as const)('sends one request for a second click after the answer (%s, %s)', async (lang, what, mine) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const sent: unknown[] = []
    for (const [stale, canEnd] of [[false, false], [false, true], [true, false], [true, true]] as const) {
      const { written, points } = await press(lang, { what, canEnd, mine: [...mine], stale, place: 'last' })
      at(points[4]!)?.click()
      await settle()
      sent.push(...written.map((w) => w.body))
      clear()
    }
    expect(sent).toEqual(Array.from({ length: 4 }, () => ({ answers: ['2'] })))
  })

  test.each(['de', 'en'] as const)('shows the whole question where "End poll" was pressed, without scrolling (%s)', { timeout: 60_000 }, async (lang) => {
    document.documentElement.lang = lang
    const poll = pollOf(3, {}, (i) => ['Montag', 'Dienstag', 'Mittwoch'][i]!)
    const hidden: string[] = []
    const danger: string[] = []
    // at the end of the conversation, or with "End poll" that far from the lower edge or at the upper edge
    const PLACES = [['end', true], [0, true], [20, true], [0, false], [45, false], ['upper', false]] as const
    for (const mine of [[], ['1']]) for (const [where, last] of PLACES) {
      const { body } = await mount(width, [...range(1, 20), msg(21, poll), ...(last ? [] : range(22, 40))], async () =>
        resultOf(poll, { mine }),
      )
      const card = body.querySelector<HTMLElement>('.poll')!
      const ask = card.querySelector<HTMLButtonElement>('[data-poll="end"]')!
      const view = body.getBoundingClientRect()
      const box = ask.getBoundingClientRect()
      if (where === 'end') body.scrollTop = body.scrollHeight
      else if (where === 'upper') body.scrollTop += box.top - view.top - 1
      else body.scrollTop += box.bottom - view.bottom + where
      await settle(1)
      const points = pointsOf(ask)
      const scrolled = body.scrollTop
      ask.click()
      await settle(2)
      const name = `mine=${mine.join()} at=${where} last=${last}`
      for (const part of card.querySelectorAll('.poll-question, .poll-confirm button')) {
        const { top, bottom } = part.getBoundingClientRect()
        if (top < view.top || bottom > view.bottom) hidden.push(`${name}: ${part.textContent?.trim()}`)
      }
      for (const b of points.map(at).filter(sends)) danger.push(`${name}: ${b!.textContent?.trim()}`)
      if (body.scrollTop !== scrolled) hidden.push(`${name}: scrolled`)
      clear()
    }
    expect([...new Set(hidden)]).toEqual([])
    expect([...new Set(danger)]).toEqual([])
  })

  test.each(['de', 'en'] as const)('shows it in a low view too, and nothing that sends is where a button was pressed (%s)', { timeout: 60_000 }, async (lang) => {
    document.documentElement.lang = lang
    const poll = pollOf(3, {}, (i) => ['Montag', 'Dienstag', 'Mittwoch'][i]!)
    const hidden: string[] = []
    const danger: string[] = []
    for (const last of [true, false]) for (const where of [0, 30, 60, 90, 120, 150]) {
      const { body } = await mount(width, [...range(1, 20), msg(21, poll), ...(last ? [] : range(22, 40))], async () =>
        resultOf(poll, { mine: ['1'] }), 420)
      const card = body.querySelector<HTMLElement>('.poll')!
      card.querySelectorAll<HTMLInputElement>('input')[1]!.click()
      await settle(1)
      const toggle = () => card.querySelector<HTMLButtonElement>('[data-poll]')!
      const view = body.getBoundingClientRect()
      body.scrollTop += toggle().getBoundingClientRect().bottom - view.bottom + where
      await settle(1)
      const name = `at=${where} last=${last} view=${view.height}`
      const asked = pointsOf(toggle())
      toggle().click()
      await settle(2)
      const { top, bottom } = card.querySelector('.poll-confirm')!.getBoundingClientRect()
      if (top < view.top - 1 || bottom > view.bottom + 1) hidden.push(`${name}: ${top - view.top} to ${bottom - view.top}`)
      for (const b of asked.map(at).filter(sends)) danger.push(`${name} open: ${b!.textContent?.trim()}`)
      const kept = pointsOf(toggle())
      toggle().click()
      await settle(2)
      for (const b of kept.map(at).filter(sends)) danger.push(`${name} close: ${b!.textContent?.trim()}`)
      clear()
    }
    expect([...new Set(hidden)]).toEqual([])
    expect([...new Set(danger)]).toEqual([])
  })
})

describe.each([375, 1280])('/messages leaves a person where they scrolled to at %i px', (width) => {
  const answered = (poll: PollInfo, mine: string[], names: number): PollResult =>
    resultOf(poll, {
      mine,
      answers: poll.answers.map(({ id }, i) => ({
        id,
        votes: i === 0 ? names : 0,
        names: i === 0 ? Array.from({ length: names }, (_, n) => longName(n)) : [],
        unnamed: 0,
      })),
    })
  const offset = (body: HTMLElement, el: Element) => el.getBoundingClientRect().top - body.getBoundingClientRect().top

  test('when the answer to their vote arrives after they scrolled away', async () => {
    const poll = pollOf(3, { showVoters: true }, (i) => ['Montag', 'Dienstag', 'Mittwoch'][i]!)
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    const { body, written } = await mount(width, [...range(1, 20), msg(21, poll)], async (_, sent) => {
      if (sent.length === 0) return answered(poll, [], 0)
      await gate
      return answered(poll, ['2'], 8)
    })
    body.scrollTop = body.scrollHeight
    await settle()
    const card = body.querySelector<HTMLElement>('.poll')!
    card.querySelectorAll<HTMLInputElement>('input')[1]!.click()
    await settle(1)
    ;[...card.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Abstimmen')!.click()
    await settle(1)
    // on to earlier messages, so far that the buttons are no longer on the screen
    body.scrollTop -= body.clientHeight + card.getBoundingClientRect().height
    await settle()
    const read = [...body.querySelectorAll<HTMLElement>('.msg')].find((row) => offset(body, row) >= 0)!
    const before = offset(body, read)
    const height = card.getBoundingClientRect().height

    release()
    await settle()

    expect(written).toHaveLength(1)
    expect(card.getBoundingClientRect().height).toBeGreaterThan(height + 100)
    expect(Math.abs(offset(body, read) - before)).toBeLessThan(2)
  })

  test('with no empty room after "try again" on a card without buttons', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const poll = pollOf(3, {}, (i) => ['Montag', 'Dienstag', 'Mittwoch'][i]!)
    let offline = false
    const { body } = await mount(width, [...range(1, 20), msg(21, poll)], async () => {
      if (offline) throw new Error('offline')
      return resultOf(poll)
    })
    roomStore.update((store) => ({ ...store, [ROOM.roomId]: { ...store[ROOM.roomId]!, archived: true } }))
    await settle()
    body.scrollTop = body.scrollHeight
    await settle()
    const card = body.querySelector<HTMLElement>('.poll')!
    const height = card.getBoundingClientRect().height
    offline = true
    await pollUpdate(msg(21, poll).eventId)
    offline = false

    card.querySelector<HTMLButtonElement>('[role="status"] button')!.click()
    await settle()

    expect([card.querySelector('[role="status"]'), card.querySelector('.poll-room')]).toEqual([null, null])
    expect(card.getBoundingClientRect().height).toBe(height)
  })
})

describe.each([375, 1280])('/messages keeps the reading position at %i px', (width) => {
  test('when a poll card above the view grows as its result arrives', async () => {
    const poll = pollOf(4, { showVoters: true }, (i) => `Termin ${i + 1}`)
    let arrive!: (result: PollResult) => void
    const late = new Promise<PollResult>((r) => { arrive = r })
    const { body } = await mount(width, [...range(1, 10), msg(11, poll), ...range(12, 45)], () => late)
    body.scrollTop = body.scrollHeight - body.clientHeight - 300
    await settle()
    const offset = (el: Element) => el.getBoundingClientRect().top - body.getBoundingClientRect().top
    const rows = [...body.querySelectorAll<HTMLElement>('.msg')]
    const top = rows.find((row) => offset(row) >= 0)!
    const card = body.querySelector<HTMLElement>('.poll')!
    expect(offset(card.closest('.msg')!)).toBeLessThan(0)
    const before = offset(top)
    const height = card.getBoundingClientRect().height

    arrive(
      resultOf(poll, {
        answers: poll.answers.map(({ id }) => ({ id, votes: 8, names: Array.from({ length: 8 }, (_, i) => longName(i)), unnamed: 0 })),
      }),
    )
    await settle()

    expect(card.getBoundingClientRect().height).toBeGreaterThan(height + 100)
    expect(Math.abs(offset(top) - before)).toBeLessThan(2)
  })
})
