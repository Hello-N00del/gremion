// Polls in the /messages timeline: a message that holds a poll is shown as its card, and the page tells the
// card when to ask for the result again. The sync stream is a fake EventSource that the test feeds by hand;
// onerror and onopen stand for a broken and a reopened stream.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, waitFor } from '@testing-library/svelte'
import { readable } from 'svelte/store'
import { tick } from 'svelte'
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
const OLD_ROOM = { roomId: '!altbau:matrix.test', name: 'Altbau-Initiative', unreadCount: 0, lastMessageTs: 0, archived: true }

const DELETED_LINE = 'Nachricht gelöscht'
const BINDING = 'Stimmungsbild, kein Beschluss. Die Chatdaten enthalten, wer wie abgestimmt hat.'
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
/** A message that holds a poll; its body is the question. */
function poll(n: number, question = `Frage ${n}`): MatrixMessage {
  return msg(n, {
    type: 'org.matrix.msc3381.poll.start',
    body: question,
    poll: {
      question,
      answers: [{ id: '1', text: 'Ja' }, { id: '2', text: 'Nein' }],
      maxSelections: 1,
      hidden: false,
    },
  })
}
/** Thirty messages, so that the page does not ask the history by itself. */
const filler = (first = 101) => Array.from({ length: 30 }, (_, i) => msg(first + i))

const POLL_URL = /^\/api\/messages\/rooms\/([^/]+)\/polls\/([^/]+)$/
const HISTORY_URL = /^\/api\/messages\/rooms\/([^/]+)\/messages(?:\?from=(.*))?$/

function stubFetch(rooms: Array<typeof ROOM>, history: MatrixMessage[] = []) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/messages/rooms' && !init?.method) {
      return { ok: true, json: async () => ({ success: true, data: rooms }) }
    }
    if (POLL_URL.test(url) && !init?.method) {
      const result = {
        answers: [{ id: '1', votes: 1 }, { id: '2', votes: 0 }],
        voters: 1, mine: [], ended: false, hidden: false, canEnd: false,
      }
      return { ok: true, json: async () => ({ success: true, data: result }) }
    }
    if (HISTORY_URL.test(url) && !init?.method) {
      return { ok: true, status: 200, json: async () => ({ success: true, data: { messages: [...history].reverse() } }) }
    }
    return { ok: true, json: async () => ({ success: true }) }
  })
  vi.stubGlobal('fetch', fetchMock)
  vi.stubGlobal('EventSource', FakeEventSource)
  return fetchMock
}

/** The event ids of the poll results asked for, in the order of the requests. */
const asked = (fetchMock: ReturnType<typeof stubFetch>) =>
  fetchMock.mock.calls
    .map(([url]) => POLL_URL.exec(url))
    .filter((match) => match !== null)
    .map((match) => decodeURIComponent(match![2]!))

const source = () => FakeEventSource.instances.at(-1)!

async function settle() {
  for (let i = 0; i < 5; i++) {
    if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(0)
    else await new Promise((resolve) => setTimeout(resolve, 0))
    await tick()
  }
}

interface Delivery { roomId?: string; events?: MatrixMessage[]; redactions?: string[]; pollUpdates?: string[] }
async function deliver(rooms: Delivery[]) {
  source().onmessage!({
    data: JSON.stringify({
      nextBatch: 's1',
      rooms: rooms.map(({ roomId = ROOM.roomId, events = [], redactions = [], pollUpdates }) => ({
        roomId, events, redactions, unreadCount: 0, ...(pollUpdates ? { pollUpdates } : {}),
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

/** Renders the page and waits until it has opened the stream. No snapshot is delivered yet. */
async function open({ rooms = [ROOM], history }: { rooms?: Array<typeof ROOM>; history?: MatrixMessage[] } = {}) {
  const fetchMock = stubFetch(rooms, history)
  const utils = render(Page)
  await waitFor(() => expect(FakeEventSource.instances.at(-1)?.onmessage).toBeTruthy())
  source().onopen?.()
  await settle()
  return { ...utils, fetchMock }
}

/** The wait of the card: 2000 ms with Math.random fixed at one half. */
function fakeWait() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.spyOn(Math, 'random').mockReturnValue(0.5)
}
async function pass(ms: number) {
  await vi.advanceTimersByTimeAsync(ms)
  await settle()
}

const cards = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>('.msg .poll')]
const questions = (container: HTMLElement) => cards(container).map((card) => card.querySelector('legend')?.textContent?.trim())
const rowsWith = (container: HTMLElement, text: string) =>
  [...container.querySelectorAll<HTMLElement>('.msg')].filter((row) => row.textContent?.includes(text))

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  roomStore.set({})
  selectedRoomId.set(null)
  syncStatus.set('connecting')
  FakeEventSource.instances = []
  document.documentElement.lang = ''
})

describe('/messages shows a poll', () => {
  it('as its card instead of the text line, with sender and time like any message', async () => {
    const { container, fetchMock } = await open()
    await deliver([{ events: [...filler(), poll(200, 'Wann treffen wir uns?')] }])

    expect(questions(container)).toEqual(['Wann treffen wir uns?'])
    const row = cards(container)[0]!.closest('.msg')!
    expect(row.querySelector('.mtext')).toBeNull()
    expect(row.querySelector('.mname')?.textContent).toBe('Testperson Zwei')
    expect(row.querySelector('.mtime')).not.toBeNull()
    expect(row.textContent).toContain(BINDING)
    expect(asked(fetchMock)).toEqual(['$m200:matrix.test'])
    expect(rowsWith(container, 'Beitrag 101')[0]!.querySelector('.mtext')?.textContent).toBe('Beitrag 101')
  })

  it('in English on an English page', async () => {
    document.documentElement.lang = 'en'
    const { container } = await open()
    await deliver([{ events: [...filler(), poll(200)] }])

    expect(cards(container)[0]!.textContent).toContain('1 person voted')
    expect(cards(container)[0]!.textContent).toContain('Opinion poll, not a resolution.')
  })

  it('without controls in an archived room', async () => {
    const { container } = await open({ rooms: [OLD_ROOM] })
    await deliver([{ roomId: OLD_ROOM.roomId, events: [...filler(), poll(200)] }])
    selectedRoomId.set(OLD_ROOM.roomId)
    await settle()

    expect(cards(container)).toHaveLength(1)
    expect(cards(container)[0]!.querySelectorAll('input, button')).toHaveLength(0)
  })

  it('that was loaded from the history', async () => {
    const { container, fetchMock } = await open({ history: [poll(1, 'Von früher?'), msg(2)] })
    await deliver([{ events: [msg(3)] }])

    expect(questions(container)).toEqual(['Von früher?'])
    expect(asked(fetchMock)).toEqual(['$m1:matrix.test'])
  })
})

describe('/messages asks for a result again', () => {
  it('once when the stream reports a vote or an end of that poll', async () => {
    const { fetchMock } = await open()
    await deliver([{ events: [...filler(), poll(200), poll(201)] }])
    fakeWait()

    await deliver([{ pollUpdates: ['$m200:matrix.test'] }])
    await deliver([{ pollUpdates: ['$m200:matrix.test', '$unknown:matrix.test'] }])
    expect(asked(fetchMock)).toHaveLength(2)
    await pass(2000)
    expect(asked(fetchMock)).toEqual(['$m200:matrix.test', '$m201:matrix.test', '$m200:matrix.test'])
    await pass(10_000)
    expect(asked(fetchMock)).toHaveLength(3)
  })

  it('not for a batch without the list', async () => {
    const { fetchMock, container } = await open()
    await deliver([{ events: [...filler(), poll(200)] }])
    fakeWait()

    await deliver([{ events: [msg(201)] }])
    await pass(10_000)
    expect(asked(fetchMock)).toHaveLength(1)
    expect(rowsWith(container, 'Beitrag 201')).toHaveLength(1)
  })

  it('for every card when the stream opens again after a break, not when it opens first', async () => {
    // the room still holds its polls from an earlier visit, so the cards are there before the stream opens
    roomStore.set({ [ROOM.roomId]: { ...ROOM, messages: [poll(200), poll(201)] } })
    selectedRoomId.set(ROOM.roomId)
    const fetchMock = stubFetch([ROOM])
    const { container } = render(Page)
    await waitFor(() => expect(FakeEventSource.instances.at(-1)?.onmessage).toBeTruthy())
    await settle()
    expect(cards(container)).toHaveLength(2)
    fakeWait()
    source().onopen?.()
    await deliver([{ events: [...filler(), poll(200), poll(201)] }])
    await pass(10_000)
    expect(asked(fetchMock)).toHaveLength(2)

    await reconnect()
    await deliver([{ events: [...filler(), poll(200), poll(201)] }])
    await pass(2000)
    expect(asked(fetchMock).slice(2).sort()).toEqual(['$m200:matrix.test', '$m201:matrix.test'])
    await pass(10_000)
    expect(asked(fetchMock)).toHaveLength(4)
  })

  it('also after a second break, when a vote was reported in between', async () => {
    const { fetchMock } = await open()
    fakeWait()
    await deliver([{ events: [...filler(), poll(200)] }])

    for (const step of [reconnect, () => deliver([{ pollUpdates: ['$m200:matrix.test'] }]), reconnect]) {
      await step()
      await pass(2000)
    }
    expect(asked(fetchMock)).toHaveLength(4)
  })
})

describe('/messages and a deleted poll', () => {
  it('replaces the card by the deleted line and asks nothing more', async () => {
    const { container, fetchMock } = await open()
    fakeWait()
    await deliver([{ events: [...filler(), poll(200, 'Geheime Frage?')] }])

    await deliver([{ redactions: ['$m200:matrix.test'], pollUpdates: ['$m200:matrix.test'] }])
    await pass(10_000)

    expect(cards(container)).toEqual([])
    expect(rowsWith(container, DELETED_LINE)).toHaveLength(1)
    expect(container.textContent).not.toContain('Geheime Frage?')
    expect(asked(fetchMock)).toHaveLength(1)
  })

  it('shows the deleted line for a message and a poll deleted between two first snapshots, for good', async () => {
    const { container, fetchMock } = await open()
    fakeWait()
    const message = msg(150, { body: 'Wird gelöscht' })
    await deliver([{ events: [...filler(), message, poll(200, 'Auch gelöscht?')] }])
    expect(cards(container)).toHaveLength(1)

    await reconnect()
    const gone = { deleted: true, body: '', poll: undefined }
    await deliver([{ events: [...filler(), { ...message, ...gone }, { ...poll(200), ...gone }] }])

    expect(cards(container)).toEqual([])
    expect(rowsWith(container, DELETED_LINE)).toHaveLength(2)
    expect(container.textContent).not.toContain('Wird gelöscht')
    expect(container.textContent).not.toContain('Auch gelöscht?')

    // a later copy that is not marked deleted brings neither back
    await deliver([{ events: [message, poll(200, 'Auch gelöscht?')] }])
    await pass(10_000)
    expect(cards(container)).toEqual([])
    expect(rowsWith(container, DELETED_LINE)).toHaveLength(2)
    expect(container.textContent).not.toContain('Wird gelöscht')
    expect(container.textContent).not.toContain('Auch gelöscht?')
    expect(asked(fetchMock)).toHaveLength(1)
  })
})
