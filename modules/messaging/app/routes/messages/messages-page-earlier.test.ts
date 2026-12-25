// Earlier messages in the /messages timeline: the page asks the history route by itself when a first
// sync snapshot brought few entries for the open room, and on the button "Ältere Nachrichten laden".
// The sync stream is a fake EventSource that the test feeds by hand; onopen stands for a (re)connect.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, fireEvent, within, waitFor } from '@testing-library/svelte'
import { readable, get } from 'svelte/store'
import { tick } from 'svelte'
import { toast } from 'svelte-sonner'
import { roomStore, selectedRoomId, syncStatus } from '$lib/stores/matrix'
import type { MatrixMessage } from '$lib/stores/matrix'

vi.mock('$app/environment', () => ({ browser: true, building: false, dev: true, version: 'test' }))
vi.mock('$app/stores', () => ({
  page: readable({ data: { session: { user: { id: 'user-1', roles: ['member'] } }, brand: null } }),
}))
vi.mock('$app/state', () => ({
  page: { url: new URL('http://localhost/messages'), data: { brand: null } },
}))
vi.mock('$app/navigation', () => ({ invalidate: () => Promise.resolve() }))
vi.mock('svelte-sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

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
const SECOND = { roomId: '!plenum:matrix.test', name: 'Plenum', unreadCount: 0, lastMessageTs: 0, archived: false }
const OLD_ROOM = { roomId: '!altbau:matrix.test', name: 'Altbau-Initiative', unreadCount: 0, lastMessageTs: 0, archived: true }

const LOAD = 'Ältere Nachrichten laden'
const ROOM_START = 'Hier beginnt der Raum.'
const DELETED_LINE = 'Nachricht gelöscht'
const BASE = Date.UTC(2026, 0, 15, 8, 0)

/** Message number n; a higher number is newer. */
function msg(n: number, extra: Partial<MatrixMessage> = {}): MatrixMessage {
  return {
    eventId: `$m${n}:matrix.test`,
    sender: '@zwei:matrix.test',
    senderDisplayName: 'Testperson Zwei',
    type: 'm.text',
    body: `Beitrag ${n}`,
    ts: BASE + n * 60_000,
    ...extra,
  }
}
/** Messages first..last, oldest first (the order of a sync snapshot). */
const range = (first: number, last: number) =>
  Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => msg(first + i))

type Answer = { ok: boolean; status: number; json: () => Promise<unknown> }
type History = (roomId: string, from: string | null) => Promise<Answer>

/** A history page as the route sends it: newest first. */
const pageOf = (messages: MatrixMessage[], end?: string): Answer => ({
  ok: true,
  status: 200,
  json: async () => ({ success: true, data: { messages: [...messages].reverse(), ...(end ? { end } : {}) } }),
})
const failed: Answer = { ok: false, status: 502, json: async () => ({ message: 'Bad Gateway' }) }

function deferred() {
  let resolve!: (answer: Answer) => void
  const promise = new Promise<Answer>((r) => { resolve = r })
  return { promise, resolve }
}

const HISTORY_URL = /^\/api\/messages\/rooms\/([^/]+)\/messages(?:\?from=(.*))?$/

function historyCalls(fetchMock: ReturnType<typeof vi.fn>): Array<{ roomId: string; from: string | null }> {
  return fetchMock.mock.calls
    .filter((c) => !(c[1] as RequestInit | undefined)?.method)
    .map((c) => HISTORY_URL.exec(c[0] as string))
    .filter((match) => match !== null)
    .map((match) => ({
      roomId: decodeURIComponent(match![1]!),
      from: match![2] === undefined ? null : decodeURIComponent(match![2]),
    }))
}

const source = () => FakeEventSource.instances.at(-1)!

async function settle() {
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0))
    await tick()
  }
}

async function deliver(rooms: Array<{ roomId?: string; events?: MatrixMessage[]; redactions?: string[]; cutOffAt?: string }>) {
  source().onmessage!({
    data: JSON.stringify({
      nextBatch: 's1',
      rooms: rooms.map((r) => ({
        roomId: r.roomId ?? ROOM.roomId,
        events: r.events ?? [],
        unreadCount: 0,
        redactions: r.redactions ?? [],
        cutOffAt: r.cutOffAt,
      })),
    }),
  } as MessageEvent)
  await settle()
}

async function reconnect() {
  source().onerror?.()
  source().onopen?.()
  await settle()
}

function stubFetch(history: History, rooms: Array<typeof ROOM>) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/messages/rooms' && !init?.method) {
      return { ok: true, json: async () => ({ success: true, data: rooms }) }
    }
    const match = HISTORY_URL.exec(url)
    if (match && !init?.method) {
      return history(decodeURIComponent(match[1]!), match[2] === undefined ? null : decodeURIComponent(match[2]))
    }
    return { ok: true, json: async () => ({ success: true }) }
  })
  vi.stubGlobal('fetch', fetchMock)
  vi.stubGlobal('EventSource', FakeEventSource)
  return fetchMock
}

/** Renders the page and waits until it has opened the stream. No snapshot is delivered yet. */
async function open({ history = async () => pageOf([]), rooms = [ROOM] }: { history?: History; rooms?: Array<typeof ROOM> } = {}) {
  const fetchMock = stubFetch(history, rooms)
  const utils = render(Page)
  await waitFor(() => expect(FakeEventSource.instances.at(-1)?.onmessage).toBeTruthy())
  source().onopen?.()
  await settle()
  return { ...utils, fetchMock }
}

const rows = () => Array.from(document.querySelectorAll<HTMLElement>('.chat-body .msg'))
const texts = () => rows().map((r) => r.querySelector('.mtext')?.textContent?.trim())
const bodies = (first: number, last: number) => range(first, last).map((m) => m.body)
const loadButton = (name = LOAD) => within(document.body).queryByRole('button', { name })
const roomButton = (name: string) =>
  within(document.querySelector<HTMLElement>('.room-list')!).getByRole('button', { name: new RegExp(name) })

async function clickLoad() {
  const button = loadButton()
  expect(button, `the button "${LOAD}"`).toBeTruthy()
  button!.focus()
  await fireEvent.click(button!)
  await settle()
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.mocked(toast.error).mockClear()
  FakeEventSource.instances = []
  roomStore.set({})
  selectedRoomId.set(null)
  syncStatus.set('connecting')
  document.documentElement.lang = ''
})

describe('/messages — the first history page by itself', () => {
  for (const count of [0, 29]) {
    it(`asks once without from after a first snapshot with ${count} entries, and shows the messages`, async () => {
      const { fetchMock } = await open({ history: async () => pageOf(range(1, 40)) })

      await deliver([{ events: range(41 - count, 40) }])

      expect(historyCalls(fetchMock)).toEqual([{ roomId: ROOM.roomId, from: null }])
      expect(texts()).toEqual(bodies(1, 40))
    })
  }

  it('does not ask after a first snapshot with 30 entries', async () => {
    const { fetchMock } = await open()

    await deliver([{ events: range(1, 30) }])

    expect(rows()).toHaveLength(30)
    expect(historyCalls(fetchMock)).toEqual([])
  })

  it('asks nothing before the snapshot', async () => {
    const { fetchMock } = await open()

    expect(get(selectedRoomId)).toBe(ROOM.roomId)
    expect(loadButton()).toBeTruthy()
    expect(historyCalls(fetchMock)).toEqual([])
  })

  it('asks for the open room only, and for another one when it is opened, once per snapshot', async () => {
    const { fetchMock } = await open({ rooms: [ROOM, SECOND] })

    // The second room is not named by the snapshot: it brought no entry.
    await deliver([{ events: range(1, 3) }])
    expect(historyCalls(fetchMock).map((c) => c.roomId)).toEqual([ROOM.roomId])

    await fireEvent.click(roomButton(SECOND.name))
    await settle()
    await fireEvent.click(roomButton(ROOM.name))
    await settle()
    await fireEvent.click(roomButton(SECOND.name))
    await settle()

    expect(historyCalls(fetchMock).map((c) => c.roomId)).toEqual([ROOM.roomId, SECOND.roomId])
  })

  it('asks again after a reconnect with few entries, not for a later batch of the same stream', async () => {
    const { fetchMock } = await open()

    await deliver([{ events: range(1, 3) }])
    await deliver([{ events: [msg(4)] }])
    expect(historyCalls(fetchMock)).toHaveLength(1)

    await reconnect()
    expect(historyCalls(fetchMock)).toHaveLength(1)
    await deliver([{ events: range(3, 4) }])

    expect(historyCalls(fetchMock)).toEqual([
      { roomId: ROOM.roomId, from: null },
      { roomId: ROOM.roomId, from: null },
    ])
  })

  it('asks for an archived room when it is opened', async () => {
    const { fetchMock } = await open({
      rooms: [ROOM, OLD_ROOM],
      history: async (roomId) => pageOf(roomId === OLD_ROOM.roomId ? range(5, 6) : []),
    })
    await deliver([{ events: range(1, 30) }, { roomId: OLD_ROOM.roomId, events: [] }])

    await fireEvent.click(roomButton(OLD_ROOM.name))
    await settle()

    expect(historyCalls(fetchMock)).toEqual([{ roomId: OLD_ROOM.roomId, from: null }])
    expect(texts()).toEqual(bodies(5, 6))
    expect(within(document.body).getByText(ROOM_START)).toBeTruthy()
  })

  it('asks after the running request when a new snapshot arrived during it', async () => {
    const first = deferred()
    let asked = 0
    const { fetchMock } = await open({ history: async () => (++asked === 1 ? first.promise : pageOf(range(1, 4))) })
    await deliver([{ events: range(2, 3) }])

    await reconnect()
    await deliver([{ events: range(2, 3) }])
    expect(historyCalls(fetchMock)).toHaveLength(1)

    first.resolve(pageOf(range(2, 3)))
    await settle()

    expect(historyCalls(fetchMock)).toHaveLength(2)
    expect(texts()).toEqual(bodies(1, 4))
  })

  it('hands the focus to the line when its own request finds the start while the button has it', async () => {
    const running = deferred()
    await open({ history: async () => running.promise })
    await deliver([{ events: range(3, 4) }])
    loadButton()!.focus()

    running.resolve(pageOf(range(1, 4)))
    await settle()

    expect(loadButton()).toBeNull()
    expect(document.activeElement).toBe(within(document.body).getByText(ROOM_START))
  })

  it('logs a failure without a toast, without the id of a person, and keeps the button', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { fetchMock } = await open({ history: async () => failed })

    await deliver([{ events: range(1, 2) }])

    expect(historyCalls(fetchMock)).toHaveLength(1)
    expect(log).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(log.mock.calls[0])).not.toMatch(/@|Testperson|user-1/)
    expect(toast.error).not.toHaveBeenCalled()
    expect(loadButton()).toBeTruthy()
    expect(texts()).toEqual(bodies(1, 2))
  })
})

describe('/messages — the button "Ältere Nachrichten laden"', () => {
  it('is a button at the top of the list that asks without from when no page was loaded yet', async () => {
    const { fetchMock } = await open({ history: async () => pageOf(range(1, 40), 't1') })
    await deliver([{ events: range(11, 40) }])

    const button = loadButton()!
    expect(button.tagName).toBe('BUTTON')
    expect(button.getAttribute('type')).toBe('button')
    expect(button.compareDocumentPosition(rows()[0]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(button.closest('.chat-body')).toBeTruthy()

    await clickLoad()

    expect(historyCalls(fetchMock)).toEqual([{ roomId: ROOM.roomId, from: null }])
    expect(texts()).toEqual(bodies(1, 40))
  })

  it('asks from the end of the last page, and gives way to a line at the start of the room', async () => {
    const pages: Record<string, Answer> = { '': pageOf(range(21, 30), 't 1/+'), 't 1/+': pageOf(range(11, 20), 't2'), t2: pageOf(range(1, 10)) }
    const { fetchMock } = await open({ history: async (_, from) => pages[from ?? '']! })
    await deliver([{ events: range(29, 30) }])

    await clickLoad()
    expect(texts()).toEqual(bodies(11, 30))
    expect(document.activeElement).toBe(loadButton())
    expect(within(document.body).queryByText(ROOM_START)).toBeNull()

    await clickLoad()

    expect(historyCalls(fetchMock).map((c) => c.from)).toEqual([null, 't 1/+', 't2'])
    expect(texts()).toEqual(bodies(1, 30))
    expect(loadButton()).toBeNull()
    const line = within(document.body).getByText(ROOM_START)
    expect(document.activeElement).toBe(line)
    expect(line.closest('.msg')).toBeNull()
  })

  it('asks for the next page when one brings nothing new, at most three times per click', async () => {
    let n = 0
    const { fetchMock } = await open({
      history: async () => (++n < 6 ? pageOf(range(9, 10), `t${n}`) : pageOf(range(1, 2), 'last')),
    })
    await deliver([{ events: range(9, 10) }])
    expect(historyCalls(fetchMock)).toHaveLength(1)

    await clickLoad()
    expect(historyCalls(fetchMock).map((c) => c.from)).toEqual([null, 't1', 't2', 't3'])
    expect(loadButton()).toBeTruthy()

    await clickLoad()
    // The first of these two brings nothing, the second brings the older messages and ends the click.
    expect(historyCalls(fetchMock).map((c) => c.from)).toEqual([null, 't1', 't2', 't3', 't4', 't5'])
    expect(texts()).toEqual([...bodies(1, 2), ...bodies(9, 10)])
  })

  it('shows a toast when it fails, keeps the button and asks from the same place again', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    let fail = true
    const { fetchMock } = await open({
      history: async (_, from) => (from === null ? pageOf(range(5, 6), 't1') : fail ? failed : pageOf(range(3, 4), 't2')),
    })
    await deliver([{ events: range(5, 6) }])

    await clickLoad()
    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(vi.mocked(toast.error).mock.calls[0]![0]).toBe('Ältere Nachrichten konnten nicht geladen werden')
    expect(loadButton()).toBeTruthy()

    fail = false
    await clickLoad()

    expect(historyCalls(fetchMock).map((c) => c.from)).toEqual([null, 't1', 't1'])
    expect(texts()).toEqual(bodies(3, 6))
  })

  it('shows a toast when the request throws', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await open({ history: async () => { throw new Error('offline') } })
    await deliver([{ events: range(1, 30) }])

    await clickLoad()

    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(loadButton()).toBeTruthy()
  })

  it('sends one request at a time and keeps the focus on the button meanwhile', async () => {
    const running = deferred()
    const { fetchMock } = await open({ history: async () => running.promise })
    await deliver([{ events: range(1, 30) }])

    await clickLoad()
    await clickLoad()

    expect(historyCalls(fetchMock)).toHaveLength(1)
    const button = loadButton()!
    expect(button.getAttribute('aria-disabled')).toBe('true')
    expect(button.hasAttribute('disabled')).toBe(false)
    expect(document.activeElement).toBe(button)

    running.resolve(pageOf(range(1, 30), 't1'))
    await settle()
    expect(loadButton()!.getAttribute('aria-disabled')).not.toBe('true')
  })

  it('puts an answer into its own room after another room was opened', async () => {
    const running = deferred()
    await open({
      rooms: [ROOM, SECOND],
      history: async (roomId) => (roomId === ROOM.roomId ? running.promise : pageOf([])),
    })
    await deliver([{ events: range(3, 4) }, { roomId: SECOND.roomId, events: [msg(90)] }])

    await fireEvent.click(roomButton(SECOND.name))
    await settle()
    running.resolve(pageOf(range(1, 4)))
    await settle()

    expect(texts()).toEqual(bodies(90, 90))
    expect(get(roomStore)[ROOM.roomId]!.messages.map((m) => m.body)).toEqual(bodies(1, 4))
    expect(get(roomStore)[SECOND.roomId]!.messages.map((m) => m.body)).toEqual(bodies(90, 90))
  })

  it('puts the answer to the button into its own room after another room was opened', async () => {
    const running = deferred()
    const { fetchMock } = await open({
      rooms: [ROOM, SECOND],
      history: async (roomId) => (roomId === ROOM.roomId ? running.promise : pageOf([])),
    })
    await deliver([{ events: range(11, 40) }, { roomId: SECOND.roomId, events: [msg(90)] }])
    await clickLoad()

    await fireEvent.click(roomButton(SECOND.name))
    await settle()
    running.resolve(pageOf(range(1, 10)))
    await settle()

    expect(historyCalls(fetchMock).filter((c) => c.roomId === ROOM.roomId)).toEqual([{ roomId: ROOM.roomId, from: null }])
    expect(texts()).toEqual(bodies(90, 90))
    expect(get(roomStore)[ROOM.roomId]!.messages.map((m) => m.body)).toEqual(bodies(1, 40))
    expect(get(roomStore)[SECOND.roomId]!.messages.map((m) => m.body)).toEqual(bodies(90, 90))
  })

  it('keeps a position that is further back when the first page is loaded again after a reconnect', async () => {
    const pages: Record<string, Answer> = { '': pageOf(range(21, 30), 't1'), t1: pageOf(range(11, 20), 't2'), t2: pageOf(range(1, 10), 't3') }
    const { fetchMock } = await open({ history: async (_, from) => pages[from ?? '']! })
    await deliver([{ events: range(29, 30) }])
    await clickLoad()

    await reconnect()
    await deliver([{ events: range(29, 30) }])
    await clickLoad()

    expect(historyCalls(fetchMock).map((c) => c.from)).toEqual([null, 't1', null, 't2'])
    expect(texts()).toEqual(bodies(1, 30))
  })

  it('keeps the loaded messages and the position when the page is left and opened again', async () => {
    const pages: Record<string, Answer> = { '': pageOf(range(21, 30), 't1'), t1: pageOf(range(11, 20), 't2'), t2: pageOf(range(1, 10)) }
    const history: History = async (_, from) => pages[from ?? '']!
    const first = await open({ history })
    await deliver([{ events: range(29, 30) }])
    await clickLoad()
    first.unmount()

    const { fetchMock } = await open({ history })
    expect(texts()).toEqual(bodies(11, 30))
    await clickLoad()

    expect(historyCalls(fetchMock).map((c) => c.from)).toEqual(['t2'])
    expect(texts()).toEqual(bodies(1, 30))
  })

  it('keeps the message the person was reading where it is', async () => {
    const running = deferred()
    await open({ history: async () => running.promise })
    await deliver([{ events: range(31, 60) }])

    // A layout of 50 px per message in a list scrolled down by 120 px.
    const body = document.querySelector<HTMLElement>('.chat-body')!
    let scrollTop = 120
    Object.defineProperty(body, 'scrollTop', { configurable: true, get: () => scrollTop, set: (v: number) => { scrollTop = v } })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const index = Array.from(body.querySelectorAll('.msg')).indexOf(this)
      const top = index < 0 ? 0 : index * 50 - scrollTop
      return { top, bottom: index < 0 ? 400 : top + 50 } as DOMRect
    })

    await clickLoad()
    running.resolve(pageOf(range(11, 60), 't1'))
    await settle()

    expect(rows()).toHaveLength(50)
    // 20 messages of 50 px came in above.
    expect(scrollTop).toBe(120 + 20 * 50)
  })
})

describe('/messages — deletions and the history', () => {
  it('shows the deleted line for a message deleted between two first snapshots, also when the history brings the old copy', async () => {
    const { fetchMock } = await open({ history: async () => pageOf(range(1, 3)) })
    await deliver([{ events: range(1, 3) }])

    await reconnect()
    await deliver([{ events: [msg(3)], redactions: [msg(2).eventId] }])

    expect(historyCalls(fetchMock)).toHaveLength(2)
    expect(texts()).toEqual(['Beitrag 1', DELETED_LINE, 'Beitrag 3'])
  })

  it('applies a deletion that arrives while a request runs to its answer', async () => {
    const running = deferred()
    await open({ history: async () => running.promise })
    await deliver([{ events: range(3, 4) }])

    // Message 1 is not loaded yet; it comes with the answer.
    await deliver([{ redactions: [msg(1).eventId] }])
    running.resolve(pageOf(range(1, 4)))
    await settle()

    expect(texts()).toEqual([DELETED_LINE, 'Beitrag 2', 'Beitrag 3', 'Beitrag 4'])
    expect(get(roomStore)[ROOM.roomId]!.messages[0]!.body).toBe('')
  })

  it('drops the answer to its own request when the page was left in the meantime', async () => {
    const running = deferred()
    const first = await open({ history: async () => running.promise })
    await deliver([{ events: range(3, 4) }])
    first.unmount()

    await open()
    expect(FakeEventSource.instances).toHaveLength(2)
    // The deletion of a message the list does not hold, reported to the page that is open now.
    await deliver([{ events: range(5, 34), redactions: [msg(1).eventId] }])
    running.resolve(pageOf(range(1, 4), 't1'))
    await settle()

    expect(texts()).toEqual(bodies(3, 34))
  })

  it('drops the answer to the button, and asks no further, when the page was left in the meantime', async () => {
    const running = deferred()
    const first = await open({ history: async () => running.promise })
    await deliver([{ events: range(5, 34) }])
    await clickLoad()
    first.unmount()

    const { fetchMock } = await open()
    await deliver([{ events: range(5, 34), redactions: [msg(1).eventId] }])
    // Nothing new in it for the list, but an end: a page that is still open would ask for the next one.
    running.resolve(pageOf(range(5, 6), 't1'))
    await settle()

    expect(historyCalls(fetchMock)).toEqual([])
    expect(get(roomStore)[ROOM.roomId]!.historyEnd).toBeUndefined()
  })

  it('says nothing about a request that fails after the page was left', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const running = deferred()
    const first = await open({ history: async () => running.promise })
    await deliver([{ events: range(5, 34) }])
    await clickLoad()
    first.unmount()

    running.resolve(failed)
    await settle()

    expect(toast.error).not.toHaveBeenCalled()
  })

  it.each([
    ['answers', async () => ({ ok: true, json: async () => ({ success: true, data: [ROOM] }) })],
    ['fails', async () => { throw new Error('offline') }],
  ])('opens no stream, keeps the rooms and says nothing when the room list %s after the page was left', async (_name, answer) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    let arrive!: () => void
    const late = new Promise<void>((r) => { arrive = r })
    vi.stubGlobal('fetch', vi.fn(async () => { await late; return answer() }))
    vi.stubGlobal('EventSource', FakeEventSource)
    const page = render(Page)
    await settle()
    page.unmount()

    arrive()
    await settle()

    expect([FakeEventSource.instances.length, vi.mocked(toast.error).mock.calls.length]).toEqual([0, 0])
    // The page opened next asks for itself: a late answer of this one fills and opens nothing.
    expect([get(roomStore), get(selectedRoomId)]).toEqual([{}, null])
  })

  it('takes a deleted copy of the history over the loaded message', async () => {
    await open({ history: async () => pageOf([msg(1), msg(2, { body: '', deleted: true })]) })

    await deliver([{ events: range(1, 2) }])

    expect(texts()).toEqual(['Beitrag 1', DELETED_LINE])
  })

  it('shows a poll of the history with its question and keeps its poll field', async () => {
    const poll = {
      question: 'Welcher Tag passt?',
      answers: [
        { id: '1', text: 'Montag' },
        { id: '2', text: 'Dienstag' },
      ],
      maxSelections: 1,
      hidden: false,
    }
    await open({
      history: async () => pageOf([msg(1, { type: 'org.matrix.msc3381.poll.start', body: poll.question, poll })]),
    })

    await deliver([{ events: [msg(2)] }])

    // the poll stands as its card, the question as the legend; the message after it keeps its text line
    expect(document.body.querySelector('.msg legend')?.textContent).toBe(poll.question)
    expect(texts()).toEqual([undefined, 'Beitrag 2'])
    expect(get(roomStore)[ROOM.roomId]!.messages[0]!.poll).toEqual(poll)
  })
})

describe('/messages — earlier messages in English', () => {
  it('uses "Load earlier messages" and says where the room starts', async () => {
    document.documentElement.lang = 'en'
    await open({ history: async () => pageOf(range(1, 2)) })
    await deliver([{ events: range(1, 30) }])

    const button = loadButton('Load earlier messages')!
    expect(button).toBeTruthy()
    await fireEvent.click(button)
    await settle()

    expect(within(document.body).getByText('This is the start of the room.')).toBeTruthy()
  })
})

const MISSING = 'Hier können Nachrichten fehlen.'
const LOAD_MISSING = 'Fehlende Nachrichten laden'

/** The list as it reads: the bodies, with the mark of a hole where it stands. */
const timeline = () =>
  Array.from(document.querySelectorAll<HTMLElement>('.chat-body .msg, .chat-body .chat-gap')).map((el) =>
    el.classList.contains('chat-gap') ? '(gap)' : el.querySelector('.mtext')?.textContent?.trim()
  )
const missingButton = () => within(document.body).queryByRole('button', { name: LOAD_MISSING })
async function clickMissing() {
  const button = missingButton()
  expect(button, `the button "${LOAD_MISSING}"`).toBeTruthy()
  button!.focus()
  await fireEvent.click(button!)
  await settle()
}

/** A room read from its start with messages 1 to 5, whose stream then broke and came back with 41 to 70 only. */
async function missedWhileAway(after: History) {
  const first: History = async () => pageOf(range(1, 5))
  let history = first
  const opened = await open({ history: (roomId, from) => history(roomId, from) })
  await deliver([{ events: range(1, 5) }])
  history = after
  await reconnect()
  await deliver([{ events: range(41, 70), cutOffAt: 't41' }])
  return opened
}

describe('/messages — messages missed while the stream was away', () => {
  it('marks the place where messages may be missing, and asks for none by itself', async () => {
    const { fetchMock } = await missedWhileAway(async () => pageOf([]))

    expect(timeline()).toEqual([...bodies(1, 5), '(gap)', ...bodies(41, 70)])
    expect(within(document.body).getByText(MISSING)).toBeTruthy()
    expect(missingButton()).toBeTruthy()
    // the one request from before the break
    expect(historyCalls(fetchMock)).toEqual([{ roomId: ROOM.roomId, from: null }])
  })

  it('loads them from where the snapshot was cut off, a page per click, until it meets what was there', async () => {
    const pages: Record<string, Answer> = { t41: pageOf(range(11, 40), 't11'), t11: pageOf(range(3, 10), 't3') }
    const { fetchMock } = await missedWhileAway(async (_, from) => pages[from ?? '']!)

    await clickMissing()
    expect(timeline()).toEqual([...bodies(1, 5), '(gap)', ...bodies(11, 70)])

    await clickMissing()
    expect(timeline()).toEqual(bodies(1, 70))
    expect(missingButton()).toBeNull()
    expect(historyCalls(fetchMock).map((c) => c.from)).toEqual([null, 't41', 't11'])
    // the start of the room was read before the break and is still known
    expect(within(document.body).getByText(ROOM_START)).toBeTruthy()
    // the button is gone with the mark: the focus stays at the place
    expect(document.activeElement?.getAttribute('data-event')).toBe(msg(5).eventId)
  })

  it('takes the mark away when a page reaches the start of the room', async () => {
    await missedWhileAway(async () => pageOf(range(20, 40)))

    await clickMissing()

    expect(timeline()).toEqual([...bodies(1, 5), ...bodies(20, 70)])
  })

  it('asks at most three times for a click whose pages bring nothing new', async () => {
    const pages: Record<string, Answer> = { t41: pageOf([], 'a'), a: pageOf([], 'b'), b: pageOf([], 'c'), c: pageOf(range(4, 40), 'd') }
    const { fetchMock } = await missedWhileAway(async (_, from) => pages[from ?? '']!)

    await clickMissing()
    expect(historyCalls(fetchMock).map((c) => c.from)).toEqual([null, 't41', 'a', 'b'])

    await clickMissing()
    expect(timeline()).toEqual(bodies(1, 70))
  })

  it('keeps the mark and says so when the request fails', async () => {
    const { fetchMock } = await missedWhileAway(async () => failed)
    vi.spyOn(console, 'error').mockImplementation(() => {})

    await clickMissing()
    await clickMissing()

    expect(historyCalls(fetchMock).map((c) => c.from)).toEqual([null, 't41', 't41'])
    expect(toast.error).toHaveBeenCalledTimes(2)
    expect(timeline()).toEqual([...bodies(1, 5), '(gap)', ...bodies(41, 70)])
  })

  it.each([
    ['holds a message that was there', { events: range(5, 34), cutOffAt: 't5' }],
    ['was not cut off', { events: range(41, 70) }],
  ])('marks nothing when the new snapshot %s', async (_, snapshot) => {
    await open({ history: async () => pageOf(range(1, 5)) })
    await deliver([{ events: range(1, 5) }])

    await reconnect()
    await deliver([snapshot])

    expect(missingButton()).toBeNull()
    expect(timeline()).not.toContain('(gap)')
  })

  it('marks the end of the list when the new snapshot is cut off and holds nothing, until the newest page meets it', async () => {
    let history: History = async () => pageOf(range(1, 5))
    const running = deferred()
    await open({ history: (roomId, from) => history(roomId, from) })
    await deliver([{ events: range(1, 5) }])

    history = async () => running.promise
    await reconnect()
    await deliver([{ events: [], cutOffAt: 'now' }])
    expect(timeline()).toEqual([...bodies(1, 5), '(gap)'])

    // the page asked for by itself after the snapshot holds the newest messages, down to one that was there
    running.resolve(pageOf(range(4, 9), 't4'))
    await settle()
    expect(timeline()).toEqual(bodies(1, 9))
  })

  it('does not take in a page that was asked for before the break, and keeps the mark', async () => {
    const running = deferred()
    await open({ history: async () => running.promise })
    await deliver([{ events: range(4, 5) }])
    await reconnect()
    await deliver([{ events: range(41, 70), cutOffAt: 't41' }])

    running.resolve(pageOf(range(1, 5)))
    await settle()

    expect(timeline()).toEqual([...bodies(4, 5), '(gap)', ...bodies(41, 70)])
    expect(loadButton()).toBeTruthy()
  })

  it('marks a second place for a second break, and fills each from its own start', async () => {
    const pages: Record<string, Answer> = { t41: pageOf(range(5, 40), 't5'), t101: pageOf(range(70, 100), 't70') }
    await missedWhileAway(async (_, from) => pages[from ?? ''] ?? pageOf([]))
    await reconnect()
    await deliver([{ events: range(101, 130), cutOffAt: 't101' }])
    expect(timeline()).toEqual([...bodies(1, 5), '(gap)', ...bodies(41, 70), '(gap)', ...bodies(101, 130)])

    await fireEvent.click(within(document.body).getAllByRole('button', { name: LOAD_MISSING })[1]!)
    await settle()

    expect(timeline()).toEqual([...bodies(1, 5), '(gap)', ...bodies(41, 130)])
  })

  it('keeps the mark when the page is left and opened again', async () => {
    const first = await missedWhileAway(async () => pageOf([]))
    first.unmount()

    await open()

    expect(timeline()).toEqual([...bodies(1, 5), '(gap)', ...bodies(41, 70)])
  })

  it('marks the hole when the messages were missed while the person was elsewhere in the app', async () => {
    const first = await open({ history: async () => pageOf(range(1, 5)) })
    await deliver([{ events: range(1, 5) }])
    first.unmount()

    await open()
    await deliver([{ events: range(41, 70), cutOffAt: 't41' }])

    expect(timeline()).toEqual([...bodies(1, 5), '(gap)', ...bodies(41, 70)])
  })

  it('no longer says where the room starts when it was empty and then got more than a snapshot holds', async () => {
    let history: History = async () => pageOf([])
    const { fetchMock } = await open({ history: (roomId, from) => history(roomId, from) })
    await deliver([{ events: [] }])
    expect(within(document.body).getByText(ROOM_START)).toBeTruthy()

    history = async () => pageOf(range(11, 40))
    await reconnect()
    await deliver([{ events: range(41, 70), cutOffAt: 't41' }])

    expect(within(document.body).queryByText(ROOM_START)).toBeNull()
    await clickLoad()
    expect(historyCalls(fetchMock).map((c) => c.from)).toEqual([null, 't41'])
    expect(timeline()).toEqual(bodies(11, 70))
    // that page reached the start
    expect(within(document.body).getByText(ROOM_START)).toBeTruthy()
  })
})

describe('/messages — what closes a marked place', () => {
  it('keeps it when "load earlier" at the top reaches the start of the room', async () => {
    let newest = 100
    await open({ history: async (_, from) => paged(newest, from) })
    await deliver([{ events: range(71, 100), cutOffAt: 't71' }])
    newest = 300
    await reconnect()
    await deliver([{ events: range(271, 300), cutOffAt: 't271' }])

    await clickLoad()
    await clickLoad()

    expect(within(document.body).getByText(ROOM_START)).toBeTruthy()
    expect(timeline()).toEqual([...bodies(1, 100), '(gap)', ...bodies(271, 300)])
  })

  it('takes it away when a page from the newest message reaches the entry before it', async () => {
    let history: History = async () => failed
    await open({ history: (roomId, from) => history(roomId, from) })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await deliver([{ events: range(1, 5) }])
    await reconnect()
    await deliver([{ events: range(16, 45), cutOffAt: 't16' }])
    expect(timeline()).toEqual([...bodies(1, 5), '(gap)', ...bodies(16, 45)])

    history = async (_, from) => paged(45, from)
    await clickLoad()

    expect(timeline()).toEqual(bodies(1, 45))
  })

  it('takes away an earlier place too when a page of a later one reaches the entry before it', async () => {
    const pages: Record<string, Answer> = { t101: pageOf(range(3, 100), 't3') }
    await missedWhileAway(async (_, from) => pages[from ?? ''] ?? pageOf([]))
    await reconnect()
    await deliver([{ events: range(101, 130), cutOffAt: 't101' }])

    await fireEvent.click(within(document.body).getAllByRole('button', { name: LOAD_MISSING })[1]!)
    await settle()

    expect(timeline()).toEqual(bodies(1, 130))
  })

  it('takes it away when a batch of the stream holds the entry before it', async () => {
    await missedWhileAway(async () => pageOf([]))
    await reconnect()

    await deliver([{ events: range(5, 80), cutOffAt: 't5' }])

    expect(timeline()).toEqual(bodies(1, 80))
  })

  it('asks from the later cut when two batches without entries left one place', async () => {
    let history: History = async () => pageOf(range(1, 5))
    const { fetchMock } = await open({ history: (roomId, from) => history(roomId, from) })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await deliver([{ events: range(1, 5) }])
    history = async (_, from) => (from === null ? failed : pageOf(range(4, 9), 't4'))
    await reconnect()
    await deliver([{ events: [], cutOffAt: 'first' }])
    await reconnect()
    await deliver([{ events: [], cutOffAt: 'second' }])

    await clickMissing()

    expect(historyCalls(fetchMock).at(-1)?.from).toBe('second')
    expect(missingButton()).toBeNull()
  })
})

/** The history of a room that holds messages 1 to newest, 50 to a page, as the route sends it. */
function paged(newest: number, from: string | null): Answer {
  const last = from ? Number(from.slice(1)) - 1 : newest
  const first = Math.max(1, last - 49)
  return pageOf(range(first, last), first > 1 ? `t${first}` : undefined)
}

describe('/messages — a history page that does not connect to the list', () => {
  it('marks the hole when a room is opened while the stream is away and more than a page was missed', async () => {
    let newest = 5
    await open({
      history: async (roomId, from) => (roomId === SECOND.roomId ? paged(newest, from) : pageOf([])),
      rooms: [ROOM, SECOND],
    })
    await deliver([{ events: [] }, { roomId: SECOND.roomId, events: range(1, 5) }])
    await fireEvent.click(roomButton('Plenum'))
    await settle()
    await fireEvent.click(roomButton('Vorstand'))
    await reconnect()
    await deliver([{ events: [] }, { roomId: SECOND.roomId, events: range(1, 5) }])

    source().onerror?.()
    newest = 105
    await fireEvent.click(roomButton('Plenum'))
    await settle()

    const missed = [...bodies(1, 5), '(gap)', ...bodies(56, 105)]
    expect(timeline()).toEqual(missed)

    // the snapshot of the next stream meets the page just loaded, so it marks nothing itself
    source().onopen?.()
    await settle()
    await deliver([{ events: [] }, { roomId: SECOND.roomId, events: range(76, 105), cutOffAt: 't76' }])
    expect(timeline()).toEqual(missed)

    await clickMissing()
    expect(timeline()).toEqual([...bodies(1, 5), '(gap)', ...bodies(6, 105)])
    await clickMissing()
    expect(timeline()).toEqual(bodies(1, 105))
    expect(within(document.body).getByText(ROOM_START)).toBeTruthy()
  })

  it('marks the hole when "load earlier" asks from the newest message while the stream is away', async () => {
    let history: History = async () => failed
    const { fetchMock } = await open({ history: (roomId, from) => history(roomId, from) })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await deliver([{ events: range(1, 5) }])
    source().onerror?.()
    history = async (_, from) => paged(205, from)

    await clickLoad()

    const missed = [...bodies(1, 5), '(gap)', ...bodies(156, 205)]
    expect(timeline()).toEqual(missed)
    expect(within(document.body).queryByText(ROOM_START)).toBeNull()
    // one request: the click shows what it brought
    expect(historyCalls(fetchMock).map((c) => c.from)).toEqual([null, null])

    source().onopen?.()
    await settle()
    await deliver([{ events: range(176, 205), cutOffAt: 't176' }])
    // the top button alone: the place stays marked while messages are missing there
    await clickLoad()
    expect(timeline()).toEqual([...bodies(1, 5), '(gap)', ...bodies(106, 205)])
    for (let click = 0; click < 10 && loadButton(); click++) await clickLoad()

    // the list is whole, so nothing says any more that messages are missing
    expect(timeline()).toEqual(bodies(1, 205))
    expect(missingButton()).toBeNull()
    expect(within(document.body).getByText(ROOM_START)).toBeTruthy()
    expect(historyCalls(fetchMock).map((c) => c.from)).toEqual([null, null, null, 't156', 't106', 't56', 't6'])
  })

  it('does not take in the first page of an empty list after a cut-off batch arrived while it ran', async () => {
    const running = deferred()
    await open({ history: async () => running.promise })
    await deliver([{ events: [] }])
    await reconnect()
    await deliver([{ events: range(41, 70), cutOffAt: 't41' }])

    running.resolve(pageOf(range(1, 5)))
    await settle()

    expect(timeline()).toEqual(bodies(41, 70))
    expect(within(document.body).queryByText(ROOM_START)).toBeNull()
    expect(loadButton()).toBeTruthy()
  })

  it('no longer says where the room starts when it was empty and more than a page was sent while the stream was away', async () => {
    let newest = 0
    const { fetchMock } = await open({
      history: async (roomId, from) => (roomId === SECOND.roomId && newest > 0 ? paged(newest, from) : pageOf([])),
      rooms: [ROOM, SECOND],
    })
    await deliver([{ events: [] }, { roomId: SECOND.roomId, events: [] }])
    await fireEvent.click(roomButton('Plenum'))
    await settle()
    expect(within(document.body).getByText(ROOM_START)).toBeTruthy()
    await fireEvent.click(roomButton('Vorstand'))
    await reconnect()
    await deliver([{ events: [] }, { roomId: SECOND.roomId, events: [] }])

    source().onerror?.()
    newest = 105
    await fireEvent.click(roomButton('Plenum'))
    await settle()
    expect(timeline()).toEqual(bodies(56, 105))
    expect(within(document.body).queryByText(ROOM_START)).toBeNull()

    // the snapshot of the next stream meets the page just loaded and says nothing about what is before it
    source().onopen?.()
    await settle()
    await deliver([{ events: [] }, { roomId: SECOND.roomId, events: range(76, 105), cutOffAt: 't76' }])
    expect(within(document.body).queryByText(ROOM_START)).toBeNull()

    await clickLoad()
    await clickLoad()
    expect(timeline()).toEqual(bodies(1, 105))
    expect(within(document.body).getByText(ROOM_START)).toBeTruthy()
    expect(historyCalls(fetchMock).filter((c) => c.roomId === SECOND.roomId).map((c) => c.from)).toEqual([null, null, 't56', 't6'])
  })

  it('goes on from the page that filled an empty list, not from the older place where a batch without entries was cut off', async () => {
    let newest = 0
    const { fetchMock } = await open({
      history: async (roomId, from) => (roomId === SECOND.roomId && from !== 'votes' ? paged(newest, from) : pageOf([])),
      rooms: [ROOM, SECOND],
    })
    await deliver([{ events: [] }, { roomId: SECOND.roomId, events: [], cutOffAt: 'votes' }])

    source().onerror?.()
    newest = 105
    await fireEvent.click(roomButton('Plenum'))
    await settle()
    expect(timeline()).toEqual(bodies(56, 105))

    source().onopen?.()
    await settle()
    await deliver([{ events: [] }, { roomId: SECOND.roomId, events: range(76, 105), cutOffAt: 't76' }])
    await clickLoad()
    expect(timeline()).toEqual(bodies(6, 105))
    await clickLoad()

    expect(timeline()).toEqual(bodies(1, 105))
    expect(within(document.body).getByText(ROOM_START)).toBeTruthy()
    expect(historyCalls(fetchMock).filter((c) => c.roomId === SECOND.roomId).map((c) => c.from)).toEqual([null, 't56', 't6'])
  })

  it('asks once more by itself when a cut-off batch without entries arrived while the first page of an empty list ran', async () => {
    const running = deferred()
    let history: History = async () => running.promise
    const { fetchMock } = await open({ history: (roomId, from) => history(roomId, from) })
    await deliver([{ events: [] }])
    history = async (_, from) => paged(20, from)
    await deliver([{ events: [], cutOffAt: 't21' }])

    running.resolve(paged(20, null))
    await settle()

    expect(timeline()).toEqual(bodies(1, 20))
    expect(within(document.body).getByText(ROOM_START)).toBeTruthy()
    expect(historyCalls(fetchMock).map((c) => c.from)).toEqual([null, null])
  })

  it('leaves no unmarked hole when a cut-off batch arrives while a page from the newest message runs', async () => {
    const running = deferred()
    let history: History = async () => running.promise
    await open({ history: (roomId, from) => history(roomId, from) })
    await deliver([{ events: range(1, 5) }])

    history = async (_, from) => paged(230, from)
    await reconnect()
    await deliver([{ events: range(201, 230), cutOffAt: 't201' }])
    // answered before the batch was made: it stops well short of it
    running.resolve(pageOf(range(56, 105), 't56'))
    await settle()

    expect(timeline()).toEqual([...bodies(1, 5), '(gap)', ...bodies(201, 230)])
  })

  it('asks again from where the batch was cut off when a click was under way as it arrived', async () => {
    const running = deferred()
    let history: History = async () => running.promise
    const { fetchMock } = await open({ history: (roomId, from) => history(roomId, from) })

    await clickLoad()
    history = async (_, from) => paged(70, from)
    await deliver([{ events: range(41, 70), cutOffAt: 't41' }])
    running.resolve(pageOf(range(1, 5)))
    await settle()

    expect(historyCalls(fetchMock).map((c) => c.from).slice(0, 2)).toEqual([null, 't41'])
    expect(timeline()).toEqual(bodies(1, 70))
  })

  it('marks nothing when a message arrived while the first page of an empty list was running', async () => {
    const running = deferred()
    await open({ history: async () => running.promise })
    await deliver([{ events: [] }])
    await deliver([{ events: [msg(6)] }])

    // answered before that message was sent, so it cannot hold it
    running.resolve(pageOf(range(1, 5), 't1'))
    await settle()

    expect(timeline()).toEqual(bodies(1, 6))
  })

  it('marks nothing when a message arrived while "load earlier" ran on an empty list', async () => {
    const running = deferred()
    await open({ history: async () => running.promise })
    await clickLoad()
    await deliver([{ events: [msg(6)] }])

    running.resolve(pageOf(range(1, 5), 't1'))
    await settle()

    expect(timeline()).toEqual(bodies(1, 6))
  })

  it('marks the place after one request when the page from the newest message has no entry but more before it', async () => {
    let history: History = async () => failed
    const { fetchMock } = await open({ history: (roomId, from) => history(roomId, from) })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await deliver([{ events: range(1, 5) }])
    source().onerror?.()
    history = async (_, from) => (from === null ? pageOf([], 'votes') : pageOf(range(4, 9), 't4'))

    await clickLoad()

    expect(timeline()).toEqual([...bodies(1, 5), '(gap)'])
    expect(historyCalls(fetchMock).map((c) => c.from)).toEqual([null, null])

    await clickMissing()
    expect(historyCalls(fetchMock).at(-1)?.from).toBe('votes')
    expect(timeline()).toEqual(bodies(1, 9))
  })

  it('marks nothing when the page from the newest message reaches the start of the room', async () => {
    let history: History = async () => failed
    await open({ history: (roomId, from) => history(roomId, from) })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await deliver([{ events: range(1, 5) }])
    history = async () => pageOf([])

    await clickLoad()

    expect(timeline()).toEqual(bodies(1, 5))
    expect(within(document.body).getByText(ROOM_START)).toBeTruthy()
  })
})

/** A second room, not open, gets 1 to 5 and after a break what `missed` holds. Then it is opened.
 *  `newest` answers a request from the newest message, `older` one from the end of an earlier page. */
async function missedByAClosedRoom(
  missed: { events: MatrixMessage[]; cutOffAt: string }, newest: Answer, older: Record<string, Answer>
) {
  const opened = await open({
    rooms: [ROOM, SECOND],
    history: async (roomId, from) => (roomId !== SECOND.roomId ? pageOf([]) : from === null ? newest : older[from]!),
  })
  await deliver([{ roomId: SECOND.roomId, events: range(1, 5) }])
  await reconnect()
  await deliver([{ roomId: SECOND.roomId, ...missed }])
  await fireEvent.click(roomButton(SECOND.name))
  await settle()
  const froms = () => historyCalls(opened.fetchMock).filter((c) => c.roomId === SECOND.roomId).map((c) => c.from)
  return { ...opened, froms }
}

describe('/messages — earlier pages that start inside a place with missing messages', () => {
  const missed = { events: range(41, 70), cutOffAt: 't41' }

  it.each([
    ['meets the message before it', pageOf(range(3, 20), 't3')],
    ['reaches the start of the room', pageOf(range(1, 20))],
  ])('takes the mark away when the next earlier page %s', async (_, next) => {
    const { froms } = await missedByAClosedRoom(missed, pageOf(range(21, 70), 't21'), { t21: next })
    expect(timeline()).toEqual([...bodies(1, 5), '(gap)', ...bodies(41, 70)])

    await clickLoad()
    expect(timeline()).toEqual([...bodies(1, 5), '(gap)', ...bodies(21, 70)])

    await clickLoad()
    expect(froms()).toEqual([null, 't21'])
    expect(timeline()).toEqual(bodies(1, 70))
    expect(missingButton()).toBeNull()
  })

  it('takes it away too when the page from the newest message was asked for by itself', async () => {
    const few = { events: range(66, 70), cutOffAt: 't66' }
    const { froms } = await missedByAClosedRoom(few, pageOf(range(21, 70), 't21'), { t21: pageOf(range(3, 20), 't3') })
    expect(timeline()).toEqual([...bodies(1, 5), '(gap)', ...bodies(21, 70)])

    await clickLoad()

    expect(froms()).toEqual([null, 't21'])
    expect(timeline()).toEqual(bodies(1, 70))
    expect(missingButton()).toBeNull()
  })

  it('takes it away when more than one earlier page lies in between, also after leaving the page', async () => {
    const older = { t31: pageOf(range(21, 30), 't21'), t21: pageOf(range(3, 20), 't3') }
    const first = await missedByAClosedRoom(missed, pageOf(range(31, 70), 't31'), older)
    await clickLoad()
    await clickLoad()
    expect(timeline()).toEqual([...bodies(1, 5), '(gap)', ...bodies(21, 70)])
    first.unmount()

    await open({ rooms: [ROOM, SECOND], history: async (roomId, from) => (roomId === SECOND.roomId ? older[from as 't21']! : pageOf([])) })
    await clickLoad()

    expect(timeline()).toEqual(bodies(1, 70))
    expect(missingButton()).toBeNull()
  })

  it('keeps the mark of a later break, which the earlier pages do not reach', async () => {
    await missedByAClosedRoom(missed, pageOf(range(21, 70), 't21'), { t21: pageOf(range(1, 20)) })
    await clickLoad()
    await reconnect()
    await deliver([{ roomId: SECOND.roomId, events: range(101, 130), cutOffAt: 't101' }])

    await clickLoad()

    expect(within(document.body).getByText(ROOM_START)).toBeTruthy()
    expect(timeline()).toEqual([...bodies(1, 70), '(gap)', ...bodies(101, 130)])
  })

  it('keeps the mark of an earlier place when a page of a later one was asked for by its button', async () => {
    const pages: Record<string, Answer> = {
      t301: pageOf(range(251, 300), 't251'), t101: pageOf(range(51, 100), 't51'), t51: pageOf(range(1, 50)),
    }
    const { fetchMock } = await open({ history: async (_, from) => pages[from ?? ''] ?? failed })
    await deliver([{ events: range(101, 130), cutOffAt: 't101' }])
    await reconnect()
    await deliver([{ events: range(201, 230), cutOffAt: 't201' }])
    await reconnect()
    await deliver([{ events: range(301, 330), cutOffAt: 't301' }])
    expect(timeline()).toEqual([...bodies(101, 130), '(gap)', ...bodies(201, 230), '(gap)', ...bodies(301, 330)])

    await fireEvent.click(within(document.body).getAllByRole('button', { name: LOAD_MISSING })[1]!)
    await settle()
    expect(timeline()).toEqual([...bodies(101, 130), '(gap)', ...bodies(201, 230), '(gap)', ...bodies(251, 330)])
    await clickLoad()
    await clickLoad()

    expect(historyCalls(fetchMock).map((c) => c.from)).toEqual(['t301', 't101', 't51'])
    expect(within(document.body).getByText(ROOM_START)).toBeTruthy()
    // 131 to 200 are not held: the mark after 130 stays.
    expect(timeline()).toEqual([...bodies(1, 130), '(gap)', ...bodies(201, 230), '(gap)', ...bodies(251, 330)])
  })
})

describe('/messages — an empty list', () => {
  const EMPTY = 'Noch keine Nachrichten in diesem Raum.'
  const NOT_LOADED = 'Ältere Nachrichten konnten nicht geladen werden'
  const says = (text: string) => document.querySelector('.chat-body')!.textContent!.includes(text)

  it('says that the messages could not be loaded, not that there are none, until a request succeeds', async () => {
    let history: History = async () => failed
    await open({ history: (roomId, from) => history(roomId, from) })
    vi.spyOn(console, 'error').mockImplementation(() => {})

    await deliver([{ events: [] }])

    expect([says(NOT_LOADED), says(EMPTY)]).toEqual([true, false])
    expect(loadButton()).toBeTruthy()
    expect(toast.error).not.toHaveBeenCalled()

    history = async () => pageOf([])
    await clickLoad()

    expect([says(NOT_LOADED), says(EMPTY), says(ROOM_START)]).toEqual([false, true, true])
  })

  it('says so after a click that failed, and no longer after one that brought nothing', async () => {
    let history: History = async () => pageOf([], 'further')
    await open({ history: (roomId, from) => history(roomId, from) })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await deliver([{ events: [] }])

    history = async () => failed
    await clickLoad()
    expect([says(NOT_LOADED), says(EMPTY)]).toEqual([true, false])

    history = async () => pageOf([], 'further still')
    await clickLoad()
    expect([says(NOT_LOADED), says(EMPTY)]).toEqual([false, false])
  })

  it('says nothing about messages while the start of the room is not known', async () => {
    await open({ history: async () => pageOf([], 'further') })

    expect(says(EMPTY)).toBe(false)
    await deliver([{ events: [] }])

    expect([says(NOT_LOADED), says(EMPTY)]).toEqual([false, false])
    await clickLoad()

    expect([says(NOT_LOADED), says(EMPTY)]).toEqual([false, false])
    expect(loadButton()).toBeTruthy()
  })
})

describe('/messages — a batch of the stream that cannot be taken in', () => {
  it.each([
    ['is no JSON', 'Beitrag geheim {', 'SyntaxError'],
    ['has no list of rooms', JSON.stringify({ nextBatch: 's2', note: 'Beitrag geheim' }), 'TypeError'],
  ])('logs the kind of error and nothing of the content when it %s', async (_, data, name) => {
    await open()
    await deliver([{ events: range(1, 30) }])
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})

    source().onmessage!({ data } as MessageEvent)
    await settle()

    expect(log).toHaveBeenCalledWith('[messages] a batch of the stream was not taken in', { error: name })
    expect(JSON.stringify(log.mock.calls)).not.toContain('geheim')
    expect(rows()).toHaveLength(30)
  })
})
