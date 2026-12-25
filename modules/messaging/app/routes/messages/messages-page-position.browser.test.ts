/**
 * The place a person is reading in the /messages timeline, in real Chromium (Vitest browser mode, the
 * harness of messages-room-header.browser.test.ts). The message at the top of the view stays where it
 * is when something above it changes height: an older page comes in, a message is deleted, the window
 * gets another width.
 */
import '$lib/../app.css'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, render } from '@testing-library/svelte'
import { page as vpage, userEvent } from 'vitest/browser'
import { readable } from 'svelte/store'
import { roomStore, selectedRoomId, syncStatus } from '$lib/stores/matrix'
import type { MatrixMessage } from '$lib/stores/matrix'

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

/** Message number n; a higher number is newer. The texts differ in length, so rows differ in height. */
function msg(n: number): MatrixMessage {
  return {
    eventId: `$m${n}:matrix.test`,
    sender: '@zwei:matrix.test',
    senderDisplayName: 'Testperson Zwei',
    type: 'm.text',
    body: `Beitrag ${n}. ${SENTENCE.repeat(n % 5)}`,
    ts: BASE + n * 60_000,
  }
}
/** Messages first..last, oldest first. */
const range = (first: number, last: number) => Array.from({ length: last - first + 1 }, (_, i) => msg(first + i))

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
async function settle() {
  for (let i = 0; i < 4; i++) await nextFrame()
}

async function deliver(events: MatrixMessage[], redactions: string[] = [], cutOffAt?: string) {
  FakeEventSource.instances.at(-1)!.onmessage!({
    data: JSON.stringify({ nextBatch: 's1', rooms: [{ roomId: ROOM.roomId, events, unreadCount: 0, redactions, cutOffAt }] }),
  } as MessageEvent)
  await settle()
}

/** Renders the page at a viewport width, opens the room and fills it with messages 31 to 60. pages: what the history
 *  route answers for a `from`; without one it has messages 1 to 30. */
async function mount(width: number, pages: Record<string, { messages: MatrixMessage[]; end: string }> = {}) {
  await vpage.viewport(width, 800)
  vi.stubGlobal('EventSource', FakeEventSource)
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url === '/api/messages/rooms') return { ok: true, json: async () => ({ success: true, data: [ROOM] }) }
      if (url.startsWith(`/api/messages/rooms/${encodeURIComponent(ROOM.roomId)}/messages`)) {
        // The route answers newest first.
        const from = new URL(url, 'http://localhost').searchParams.get('from') ?? ''
        const data = pages[from] ?? { messages: range(1, 30), end: 't1' }
        return { ok: true, json: async () => ({ success: true, data: { messages: [...data.messages].reverse(), end: data.end } }) }
      }
      return { ok: true, json: async () => ({ success: true }) }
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
  await deliver(range(31, 60))
  return { host, body }
}

const rows = (body: HTMLElement) => [...body.querySelectorAll<HTMLElement>('.msg')]
const number = (row: Element) => Number(/Beitrag (\d+)\./.exec(row.textContent ?? '')?.[1])
const offset = (body: HTMLElement, row: Element) => row.getBoundingClientRect().top - body.getBoundingClientRect().top
/** Where message n stands, counted from the top edge of the list. */
const offsetOf = (body: HTMLElement, n: number) => offset(body, rows(body).find((row) => number(row) === n)!)
/** The first message that begins inside the view. */
function atTop(body: HTMLElement) {
  const row = rows(body).find((el) => offset(body, el) >= 0)!
  return { n: number(row), y: offset(body, row) }
}
/** Scrolls to the middle of the list, as a person reading older messages does. */
async function scrollToMiddle(body: HTMLElement) {
  body.scrollTop = Math.round((body.scrollHeight - body.clientHeight) / 2)
  await settle()
}
async function loadOlder(host: HTMLElement) {
  host.querySelector<HTMLButtonElement>('.chat-load')!.click()
  await settle()
}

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

describe.each([375, 1280])('/messages keeps the reading position at %i px', (width) => {
  test('when an older page is loaded from the top of the list', async () => {
    const { host, body } = await mount(width)
    body.scrollTop = 0
    await settle()
    const before = offsetOf(body, 31)

    await loadOlder(host)

    expect(rows(body)).toHaveLength(60)
    expect(Math.abs(offsetOf(body, 31) - before)).toBeLessThan(2)
  })

  test('when an older page is loaded while the middle of the list is read', async () => {
    const { host, body } = await mount(width)
    await scrollToMiddle(body)
    const before = atTop(body)

    await loadOlder(host)

    expect(rows(body)).toHaveLength(60)
    expect(Math.abs(offsetOf(body, before.n) - before.y)).toBeLessThan(2)
  })

  test('when messages above the view are deleted', async () => {
    const { body } = await mount(width)
    await scrollToMiddle(body)
    const before = atTop(body)
    const height = body.scrollHeight
    // two long messages above the view
    const above = [34, 39]
    expect(before.n).toBeGreaterThan(39)

    await deliver([], above.map((n) => msg(n).eventId))

    expect(body.scrollHeight).toBeLessThan(height)
    expect(Math.abs(offsetOf(body, before.n) - before.y)).toBeLessThan(2)
  })
})

describe.each([375, 1280])('/messages with messages missed while the stream was away, at %i px', (width) => {
  test('keeps the place that is read when the mark comes and while the messages come in', async () => {
    const { host, body } = await mount(width, {
      t101: { messages: range(81, 100), end: 't81' },
      t81: { messages: range(59, 80), end: 't59' },
    })
    await scrollToMiddle(body)
    const above = atTop(body)
    const loadMissing = async () => {
      host.querySelector<HTMLButtonElement>('.chat-gap button')!.click()
      await settle()
    }

    FakeEventSource.instances.at(-1)!.onerror?.()
    FakeEventSource.instances.at(-1)!.onopen?.()
    await deliver(range(101, 130), [], 't101')
    expect(host.querySelector('.chat-gap')).not.toBeNull()
    expect(Math.abs(offsetOf(body, above.n) - above.y)).toBeLessThan(2)

    // read above the place: the messages come in below the view
    await loadMissing()
    expect(rows(body)).toHaveLength(80)
    expect(Math.abs(offsetOf(body, above.n) - above.y)).toBeLessThan(2)

    // read below the place: they come in above the view, and the mark goes
    body.scrollTop += offsetOf(body, 110)
    await settle()
    const below = atTop(body)
    await loadMissing()
    expect(host.querySelector('.chat-gap')).toBeNull()
    expect(rows(body)).toHaveLength(100)
    expect(Math.abs(offsetOf(body, below.n) - below.y)).toBeLessThan(2)
  })
})

// The delete step hands the focus back to the button that opened it; the person scrolls on with it there.
describe.each([375, 1280])('/messages when the message of the focused button is deleted elsewhere, at %i px', (width) => {
  test('keeps the place that is read, and the focus goes to the row', async () => {
    const { body } = await mount(width)
    await deliver([{ ...msg(61), own: true }])
    const row = rows(body).find((el) => number(el) === 61)!
    const button = row.querySelector<HTMLButtonElement>('.msg-delete')!
    button.focus()
    await userEvent.keyboard('{Enter}')
    await settle()
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()
    await userEvent.keyboard('{Escape}')
    await settle()
    expect(document.activeElement).toBe(button)
    body.scrollTop = 200
    await settle()

    await deliver([], [msg(61).eventId])

    expect(body.scrollTop).toBe(200)
    expect(document.activeElement).toBe(row)
  })
})

// Both widths of a pair are on the same side of the 768 px breakpoint, so the list is not built anew.
describe.each([
  [375, 740],
  [1280, 900],
])('/messages keeps the reading position when the width goes from %i to %i px', (from, to) => {
  test('the message at the top of the view stays near its place', async () => {
    const { body } = await mount(from)
    await scrollToMiddle(body)
    const before = atTop(body)
    const height = body.scrollHeight

    await vpage.viewport(to, 800)
    await settle()

    expect(body.scrollHeight).not.toBe(height)
    // the message itself wraps anew, so its own top may move by some lines
    expect(Math.abs(offsetOf(body, before.n) - before.y)).toBeLessThan(60)
  })
})
