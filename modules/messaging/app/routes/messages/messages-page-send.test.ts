// Sending a text from the /messages page: the key a message keeps while it is tried again, what the page says
// when the answer is lost or the send is refused, and that nothing typed is lost.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/svelte'
import { readable } from 'svelte/store'
import { tick } from 'svelte'
import { toast } from 'svelte-sonner'
import { installDomShims } from '$lib/components/primitives/__tests__/dom-shims'
import { roomStore, selectedRoomId, syncStatus } from '$lib/stores/matrix'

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
  onopen: (() => void) | null = null
  onerror: (() => void) | null = null
  onmessage: ((e: MessageEvent) => void) | null = null
  addEventListener() {}
  close() {}
}

import Page from './+page.svelte'

installDomShims()

const room = (roomId: string, name: string) => ({ roomId, name, unreadCount: 0, lastMessageTs: 0, archived: false })
const BOARD = room('!vorstand:matrix.test', 'Vorstand')
const FINANCE = room('!finanzen:matrix.test', 'Finanzen')

const NOT_SENT = 'Nachricht konnte nicht gesendet werden'
const NO_ANSWER =
  'Es kam keine Antwort, deine Nachricht ist vielleicht trotzdem angekommen. Du kannst sie unverändert noch einmal senden, doppelt erscheint sie dann nicht.'

type Answer = { ok: boolean; status: number; json: () => Promise<unknown> }
const ok: Answer = { ok: true, status: 200, json: async () => ({ success: true, data: { eventId: '$sent' } }) }
const status = (code: number): Answer => ({ ok: false, status: code, json: async () => ({ success: false }) })
const lost = async (): Promise<Answer> => {
  throw new TypeError('Failed to fetch')
}

/** What the send route answers, one entry per send; after the last one it answers success. */
let answers: ((init: RequestInit) => Promise<Answer>)[] = []
let posts: RequestInit[] = []

const input = () => document.querySelector<HTMLInputElement>('.chat-input input:not([type="file"])')!
const button = () => document.querySelector<HTMLButtonElement>('.chat-input button.btn-primary')!
const sent = () => posts.map((init) => JSON.parse(init.body as string) as { body: string; sendId: string; firstTry?: boolean })
const told = () => vi.mocked(toast.error).mock.calls.map(([message]) => message)

async function type(value: string) {
  await fireEvent.input(input(), { target: { value } })
  await tick()
}
/** Presses Enter and waits until the send is over. */
async function press() {
  const before = posts.length
  await fireEvent.keyDown(input(), { key: 'Enter' })
  await waitFor(() => expect(posts.length).toBe(before + 1))
  await waitFor(() => expect(button().disabled).toBe(!input().value.trim()))
}
/** Runs the step with the clock this much further on. */
async function after(ms: number, step: () => Promise<void>) {
  const later = Date.now() + ms
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => later)
  try {
    await step()
  } finally {
    clock.mockRestore()
  }
}
async function choose(name: string) {
  const list = document.querySelector<HTMLElement>('.room-list')!
  await fireEvent.click(within(list).getByRole('button', { name: new RegExp(name) }))
  await tick()
}

async function open() {
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/messages/rooms') return { ok: true, json: async () => ({ success: true, data: [BOARD, FINANCE] }) }
    if (init?.method === 'POST' && url.endsWith('/messages')) {
      posts.push(init)
      return (answers.shift() ?? (async () => ok))(init)
    }
    return { ok: true, json: async () => ({ success: true, data: { messages: [] } }) }
  }))
  vi.stubGlobal('EventSource', FakeEventSource)
  render(Page)
  await waitFor(() => expect(document.querySelector('.chat-head')).not.toBeNull())
}

beforeEach(() => {
  document.documentElement.lang = 'de'
  answers = []
  posts = []
  roomStore.set({})
  selectedRoomId.set(null)
  syncStatus.set('connecting')
  vi.mocked(toast.error).mockClear()
})
afterEach(() => {
  vi.useRealTimers()
  cleanup()
  vi.unstubAllGlobals()
  document.documentElement.lang = ''
})

describe('a text whose answer was lost', () => {
  it.each<[string, () => Promise<Answer>]>([
    ['no answer at all', lost],
    ['a server error', async () => status(503)],
    ['a gateway time-out', async () => status(504)],
  ])('stays in the field, is named as unclear and keeps its key: %s', async (_what, answer) => {
    answers = [answer]
    await open()
    await type('Sitzung um acht')

    await press()

    expect(input().value).toBe('Sitzung um acht')
    expect(told()).toEqual([NO_ANSWER])
    await press()
    expect(sent()[0]!.sendId).toMatch(/^[0-9a-f-]{36}$/)
    // Only the first try says that it is one: the server then has nothing to look for.
    expect([sent()[0]!.firstTry, sent()[1]!.firstTry]).toEqual([true, false])
    expect(sent()[1]).toEqual({ ...sent()[0], firstTry: false })
    expect(input().value).toBe('')
  })

  it('gets a new key once the text is changed', async () => {
    answers = [lost]
    await open()
    await type('Sitzung um acht')
    await press()

    await type('Sitzung um neun')
    await press()

    expect(sent()[1]!.sendId).not.toBe(sent()[0]!.sendId)
    expect(sent()[1]!.firstTry).toBe(true)
  })

  it('gets a new key once the field was emptied, also for the same words again', async () => {
    answers = [lost]
    await open()
    await type('ja')
    await press()

    await type('')
    await type('ja')
    await press()

    expect(sent()[1]!.sendId).not.toBe(sent()[0]!.sendId)
  })

  it('keeps its key when the field was emptied while it was still on its way', async () => {
    let fail!: (reason: Error) => void
    answers = [() => new Promise<Answer>((_resolve, reject) => (fail = reject))]
    await open()
    await type('ja')
    await fireEvent.keyDown(input(), { key: 'Enter' })
    await type('')
    fail(new TypeError('Failed to fetch'))
    await waitFor(() => expect(told()).toEqual([NO_ANSWER]))

    // What the message just said: sent again unchanged, it does not appear twice.
    await type('ja')
    await press()

    expect(sent()[1]).toEqual({ ...sent()[0], firstTry: false })
  })

  it.each<[string, string]>([
    ['emptied', ''],
    ['typed over', 'ja gern'],
  ])('gives up the key after two minutes, the field %s: the same words are then a new message', async (_what, instead) => {
    let fail!: (reason: Error) => void
    answers = [() => new Promise<Answer>((_resolve, reject) => (fail = reject))]
    await open()
    await type('ja')
    await fireEvent.keyDown(input(), { key: 'Enter' })
    await type(instead)
    fail(new TypeError('Failed to fetch'))
    await waitFor(() => expect(told()).toEqual([NO_ANSWER]))

    const later = Date.now() + 2 * 60_000 + 1
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => later)
    try {
      await type('ja')
      await press()
    } finally {
      clock.mockRestore()
    }

    expect(sent()[1]!.firstTry).toBe(true)
    expect(sent()[1]!.sendId).not.toBe(sent()[0]!.sendId)
  })

  it.each<[string, string]>([
    ['emptied', ''],
    ['typed over', 'ja gern'],
  ])('keeps the key when the words are back in time, the field %s, also when sent after it', async (_what, instead) => {
    let fail!: (reason: Error) => void
    answers = [() => new Promise<Answer>((_resolve, reject) => (fail = reject))]
    await open()
    await type('ja')
    await fireEvent.keyDown(input(), { key: 'Enter' })
    await type(instead)
    fail(new TypeError('Failed to fetch'))
    await waitFor(() => expect(told()).toEqual([NO_ANSWER]))

    await after(60_000, () => type('ja'))
    await after(3 * 60_000, press)

    expect(sent()[1]).toEqual({ ...sent()[0], firstTry: false })
  })

  it('does not keep it for other words that stood there in time', async () => {
    let fail!: (reason: Error) => void
    answers = [() => new Promise<Answer>((_resolve, reject) => (fail = reject))]
    await open()
    await type('ja')
    await fireEvent.keyDown(input(), { key: 'Enter' })
    await type('')
    fail(new TypeError('Failed to fetch'))
    await waitFor(() => expect(told()).toEqual([NO_ANSWER]))

    await after(60_000, () => type('nein'))
    await after(3 * 60_000, async () => {
      await type('ja')
      await press()
    })

    expect(sent()[1]!.firstTry).toBe(true)
    expect(sent()[1]!.sendId).not.toBe(sent()[0]!.sendId)
  })

  it('keeps the key for as long as the text stands in the field again, also after a second lost answer', async () => {
    let fail!: (reason: Error) => void
    answers = [() => new Promise<Answer>((_resolve, reject) => (fail = reject)), lost]
    await open()
    await type('ja')
    await fireEvent.keyDown(input(), { key: 'Enter' })
    await type('')
    fail(new TypeError('Failed to fetch'))
    await waitFor(() => expect(told()).toEqual([NO_ANSWER]))
    await type('ja')
    await press()
    await waitFor(() => expect(told()).toEqual([NO_ANSWER, NO_ANSWER]))

    const later = Date.now() + 2 * 60_000 + 1
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => later)
    try {
      await press()
    } finally {
      clock.mockRestore()
    }

    expect(sent()[2]).toEqual({ ...sent()[0], firstTry: false })
  })

  it('gets a new key in another room', async () => {
    answers = [lost]
    await open()
    await type('ja')
    await press()

    await choose('Finanzen')
    await press()

    expect(sent()[1]!.sendId).not.toBe(sent()[0]!.sendId)
  })
})

describe('a text that was sent', () => {
  it('gets a new key each time, so that the same words twice are two messages', async () => {
    await open()

    await type('ja')
    await press()
    await type('ja')
    await press()

    expect(sent()[1]!.sendId).not.toBe(sent()[0]!.sendId)
  })

  it('leaves what was typed while it was on its way', async () => {
    let answer!: (value: Answer) => void
    answers = [() => new Promise<Answer>((resolve) => (answer = resolve))]
    await open()
    await type('erste')
    await fireEvent.keyDown(input(), { key: 'Enter' })
    await type('erste und mehr')

    answer(ok)

    await waitFor(() => expect(button().disabled).toBe(false))
    expect(input().value).toBe('erste und mehr')
  })

  it('gives up its key also when other words were typed meanwhile, so that the same words later are new', async () => {
    let answer!: (value: Answer) => void
    answers = [() => new Promise<Answer>((resolve) => (answer = resolve))]
    await open()
    await type('ja')
    await fireEvent.keyDown(input(), { key: 'Enter' })
    await type('ja gern')
    answer(ok)
    await waitFor(() => expect(button().disabled).toBe(false))

    await type('ja')
    await press()

    expect(sent()[1]!.sendId).not.toBe(sent()[0]!.sendId)
    expect(sent()[1]!.firstTry).toBe(true)
  })

  it.each<[string, string[]]>([
    ['the field was emptied', ['', 'ja']],
    ['all of it was typed over', ['j', 'ja']],
  ])('leaves the same words typed anew while it was on its way: %s', async (_what, typed) => {
    let answer!: (value: Answer) => void
    answers = [() => new Promise<Answer>((resolve) => (answer = resolve))]
    await open()
    await type('ja')
    await fireEvent.keyDown(input(), { key: 'Enter' })
    for (const value of typed) await type(value)

    answer(ok)

    await waitFor(() => expect(button().disabled).toBe(false))
    expect(input().value).toBe('ja')
    // They are a second message, with a key of their own.
    await press()
    expect(sent()[1]!.sendId).not.toBe(sent()[0]!.sendId)
    expect(input().value).toBe('')
  })

  it('is taken out also after an input that changed nothing, as some keyboards send one', async () => {
    let answer!: (value: Answer) => void
    answers = [() => new Promise<Answer>((resolve) => (answer = resolve))]
    await open()
    await type('ja')
    await fireEvent.keyDown(input(), { key: 'Enter' })
    await type('ja ')

    answer(ok)

    await waitFor(() => expect(input().value).toBe(''))
  })

  it('is not sent a second time by Enter while it is on its way', async () => {
    answers = [() => new Promise<Answer>(() => {})]
    await open()
    await type('ja')

    await fireEvent.keyDown(input(), { key: 'Enter' })
    await fireEvent.keyDown(input(), { key: 'Enter' })
    await tick()

    expect(posts).toHaveLength(1)
  })
})

describe('a text that was refused', () => {
  it.each([403, 422, 429])('says that it was not sent after a %i, and keeps it', async (code) => {
    answers = [async () => status(code)]
    await open()
    await type('ja')

    await press()

    expect(told()).toEqual([NOT_SENT])
    expect(input().value).toBe('ja')
  })
})

describe('a repeat that is refused', () => {
  it.each<[string, () => Promise<Answer>, number]>([
    ['no answer', lost, 429],
    ['a server error', async () => status(503), 403],
  ])('does not say that the message is not there when the try before ended in %s', async (_what, first, code) => {
    // Twice refused: what the first try left open stays open.
    answers = [first, async () => status(code), async () => status(code)]
    await open()
    await type('ja')

    await press()
    await press()
    await press()

    expect(told()).toEqual([NO_ANSWER, NO_ANSWER, NO_ANSWER])
  })

  it('says that the message was not sent when the try before was refused too', async () => {
    answers = [async () => status(429), async () => status(429)]
    await open()
    await type('ja')

    await press()
    await press()

    expect(told()).toEqual([NOT_SENT, NOT_SENT])
  })

  it('says that another text was not sent, whatever became of the one before', async () => {
    answers = [lost, async () => status(403)]
    await open()
    await type('ja')
    await press()

    await type('nein')
    await press()

    expect(told()).toEqual([NO_ANSWER, NOT_SENT])
  })
})

describe('a send that gets no answer', () => {
  it('is given up after half a minute, so that it can be sent again', async () => {
    answers = [
      (init) => new Promise<Answer>((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted')))),
    ]
    await open()
    await type('ja')
    vi.useFakeTimers()

    await fireEvent.keyDown(input(), { key: 'Enter' })
    await vi.advanceTimersByTimeAsync(29_000)
    expect(told()).toEqual([])
    await vi.advanceTimersByTimeAsync(2_000)

    expect(told()).toEqual([NO_ANSWER])
    expect(input().value).toBe('ja')
    expect(button().disabled).toBe(false)
  })
})
