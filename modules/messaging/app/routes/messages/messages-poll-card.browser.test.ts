/**
 * The poll card in the /messages timeline, in real Chromium (Vitest browser mode, the harness of
 * messages-page-position.browser.test.ts): long answers and many long names fit the width, the rows are
 * large enough to tap, a vote can be given with the keyboard alone, a second click on the same place sends
 * nothing, and a card that grows when its result arrives leaves the message being read where it is.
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
async function settle() {
  for (let i = 0; i < 4; i++) await nextFrame()
}

type Written = { url: string; body: unknown }

/** Renders the page at a viewport width, opens the room and delivers the messages. */
async function mount(width: number, events: MatrixMessage[], result: (eventId: string, written: Written[]) => Promise<PollResult>) {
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
  host.style.height = '600px'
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
  cleanup()
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  FakeEventSource.instances = []
  roomStore.set({})
  selectedRoomId.set(null)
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
    de: { vote: 'Abstimmen', change: 'Stimme ändern', withdraw: 'Stimme zurückziehen', confirm: 'Umfrage beenden' },
    en: { vote: 'Vote', change: 'Change vote', withdraw: 'Withdraw vote', confirm: 'End poll' },
  }
  /** `ask` opens the question before the end, `keep` closes it again, `confirm` ends the poll. */
  type Press = 'vote' | 'change' | 'withdraw' | 'ask' | 'keep' | 'confirm'
  interface Case {
    what: Press
    canEnd: boolean
    /** The counted vote. */
    mine: string[]
    /** A choice that is made and not sent. */
    choose?: boolean
    /** Where the poll stands: as the last message, or with messages below it. */
    place: 'last' | 'middle'
  }

  /** The conversation with the poll in view, then one click on a button. */
  async function press(lang: 'de' | 'en', { what, canEnd, mine, choose, place }: Case) {
    document.documentElement.lang = lang
    const poll = pollOf(3, {}, (i) => ['Montag', 'Dienstag', 'Mittwoch'][i]!)
    const events = [...range(1, 20), msg(21, poll), ...(place === 'middle' ? range(22, 40) : [])]
    const { body, written } = await mount(width, events, async (_, sent) => {
      const last = sent.at(-1)?.body as { answers: string[] } | null | undefined
      return resultOf(poll, { mine: last?.answers ?? mine, canEnd, ended: last === null })
    })
    const card = body.querySelector<HTMLElement>('.poll')!
    const inView = async () => {
      if (place === 'last') body.scrollTop = body.scrollHeight
      else card.scrollIntoView({ block: 'center' })
      await settle()
    }
    await inView()
    if (choose || what === 'vote' || what === 'change') {
      card.querySelectorAll<HTMLInputElement>('input')[1]!.click()
      await settle()
      await inView()
    }
    if (what === 'keep' || what === 'confirm') {
      card.querySelector<HTMLButtonElement>('[data-poll="end"]')!.click()
      await settle()
      // the whole question, as a reader would scroll to it
      await inView()
    }
    const button =
      what === 'ask'
        ? card.querySelector<HTMLButtonElement>('[data-poll="end"]')!
        : what === 'keep'
          ? card.querySelector<HTMLButtonElement>('[data-poll="keep"]')!
          : [...card.querySelectorAll<HTMLButtonElement>('button:not([data-poll])')].find(
              (b) => b.textContent?.trim() === LABELS[lang][what],
            )!
    const points = pointsOf(button)
    button.click()
    await settle()
    return { written, points }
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
    { what: 'withdraw', canEnd: false, mine: ['1'] },
    { what: 'withdraw', canEnd: true, mine: ['1'] },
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
    ['en', 'last'],
    ['en', 'middle'],
  ] as const)('finds no button that sends anything (%s, poll %s)', { timeout: 60_000 }, async (lang, place) => {
    const found: string[] = []
    for (const one of CASES) {
      const { points } = await press(lang, { ...one, place })
      for (const b of points.map(at).filter(sends)) {
        found.push(`${one.what} end=${one.canEnd} mine=${one.mine.join()} chosen=${!!one.choose}: ${b!.textContent?.trim()}`)
      }
      cleanup()
      document.body.innerHTML = ''
      FakeEventSource.instances = []
      roomStore.set({})
      selectedRoomId.set(null)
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
      const points = pointsOf(retry)
      retry.click()
      await settle()
      for (const b of points.map(at).filter(sends)) found.push(`end=${canEnd} mine=${mine.join()}: ${b!.textContent?.trim()}`)
      cleanup()
      document.body.innerHTML = ''
      FakeEventSource.instances = []
      roomStore.set({})
      selectedRoomId.set(null)
    }
    expect([...new Set(found)]).toEqual([])
  })

  test.each([
    ['vote', []],
    ['change', ['1']],
  ] as const)('sends one request for a %s and a second click after its answer', async (what, mine) => {
    const { written, points } = await press('de', { what, canEnd: true, mine: [...mine], place: 'last' })
    at(points[4]!)?.click()
    await settle()
    expect(written.map((w) => w.body)).toEqual([{ answers: ['2'] }])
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
