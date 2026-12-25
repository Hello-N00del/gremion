// Files in the /messages timeline: a message with files shows them in place of its text line, whether it came
// with the first snapshot, live or from the history, and they go when the message is deleted. The sync stream is
// a fake EventSource that the test feeds by hand.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte'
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
const BASE = Date.UTC(2026, 0, 15, 8, 0)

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
/** A message with one photo; its body is the text that goes with it. */
const photo = (n: number, text = '', own = false) =>
  msg(n, {
    type: 'm.image',
    body: text,
    own,
    files: [{ name: `foto${n}.jpg`, type: 'image/jpeg', view: 'image', size: 1000, width: 400, height: 300 }],
  })
const poll = (n: number) =>
  msg(n, {
    type: 'org.matrix.msc3381.poll.start',
    body: 'Wann?',
    poll: { question: 'Wann?', answers: [{ id: '1', text: 'Ja' }, { id: '2', text: 'Nein' }], maxSelections: 1, hidden: false },
  })
const filler = (first = 101) => Array.from({ length: 30 }, (_, i) => msg(first + i))
const address = (n: number) =>
  `/api/messages/rooms/${encodeURIComponent(ROOM.roomId)}/messages/${encodeURIComponent(`$m${n}:matrix.test`)}/files/0`

function stubFetch(history: MatrixMessage[]) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/messages/rooms' && !init?.method) return { ok: true, json: async () => ({ success: true, data: [ROOM] }) }
    if (url.includes('/polls/')) {
      const result = { answers: [{ id: '1', votes: 1 }, { id: '2', votes: 0 }], voters: 1, mine: [], ended: false, hidden: false, canEnd: false }
      return { ok: true, json: async () => ({ success: true, data: result }) }
    }
    if (url.includes('/files/')) return { ok: false, status: 404, body: null }
    return { ok: true, status: 200, json: async () => ({ success: true, data: { messages: [...history].reverse() } }) }
  })
  vi.stubGlobal('fetch', fetchMock)
  vi.stubGlobal('EventSource', FakeEventSource)
}

const source = () => FakeEventSource.instances.at(-1)!
async function settle() {
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0))
    await tick()
  }
}
async function deliver(events: MatrixMessage[], redactions: string[] = []) {
  source().onmessage!({
    data: JSON.stringify({ nextBatch: 's1', rooms: [{ roomId: ROOM.roomId, events, redactions, unreadCount: 0 }] }),
  } as MessageEvent)
  await settle()
}
async function open(history: MatrixMessage[] = []) {
  stubFetch(history)
  const utils = render(Page)
  await waitFor(() => expect(FakeEventSource.instances.at(-1)?.onmessage).toBeTruthy())
  source().onopen?.()
  await settle()
  return utils
}

const pictures = (container: HTMLElement) => [...container.querySelectorAll('.msg img')].map((img) => img.getAttribute('src'))
const dialog = () => document.querySelector('[role="dialog"]')

beforeEach(() => {
  document.documentElement.lang = 'de'
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  roomStore.set({})
  selectedRoomId.set(null)
  syncStatus.set('connecting')
  FakeEventSource.instances = []
  document.body.style.overflow = ''
  document.documentElement.lang = ''
})

describe('/messages with files', () => {
  it('shows the same picture from the first snapshot, live and from the history', async () => {
    const { container, getByRole } = await open([photo(1)])
    await deliver([photo(2), ...filler()])
    expect(pictures(container)).toEqual([address(2)])

    await deliver([photo(200)])
    expect(pictures(container)).toEqual([address(2), address(200)])

    await fireEvent.click(getByRole('button', { name: 'Ältere Nachrichten laden' }))
    await settle()
    expect(pictures(container)).toEqual([address(1), address(2), address(200)])
  })

  it('shows the files in place of the text line, with sender, time and the delete action as before', async () => {
    const { container } = await open()
    await deliver([photo(1, 'Vom Sommerfest', true), ...filler()])

    const row = container.querySelector('.msg')!
    expect(row.querySelector('.mname')!.textContent).toBe('Testperson Zwei')
    expect(row.querySelector('.mtime')).not.toBeNull()
    expect(row.querySelector('.mtext')).toBeNull()
    expect(row.querySelector('.files-text')!.textContent).toBe('Vom Sommerfest')
    expect(row.querySelector('button[aria-label^="Nachricht löschen: Testperson Zwei, "]')).not.toBeNull()
  })

  it('takes the files away when the message is deleted while the large view shows it', async () => {
    const { container } = await open()
    await deliver([photo(1), ...filler()])
    await fireEvent.click(container.querySelector<HTMLButtonElement>('.msg button.photo')!)
    await settle()
    expect(dialog()).not.toBeNull()

    await deliver([], ['$m1:matrix.test'])

    expect(dialog()).toBeNull()
    expect(pictures(container)).toEqual([])
    expect(container.querySelector('.msg')!.textContent).toContain('Nachricht gelöscht')
    expect(document.body.style.overflow).toBe('')
    // The view and the tile it came from are gone: the focus is at the row of the message.
    expect(document.activeElement).toBe(container.querySelector('.msg'))
  })

  it('shows a poll and a photo beside each other', async () => {
    const { container } = await open()
    await deliver([photo(1), poll(2), ...filler()])

    const rows = [...container.querySelectorAll('.msg')]
    expect(rows[0]!.querySelector('img')).not.toBeNull()
    expect(rows[1]!.querySelector('.poll')).not.toBeNull()
    expect(rows[1]!.querySelector('img')).toBeNull()
  })

  it.each([
    ['de', 'Diese Datei ist nicht mehr verfügbar.'],
    ['en', 'This file is no longer available.'],
  ])('says in the language of the person that a file is gone (%s)', async (lang, sentence) => {
    document.documentElement.lang = lang
    const { container } = await open()
    await deliver([photo(1), ...filler()])

    await fireEvent.error(container.querySelector('.msg img')!)
    await settle()

    expect(container.querySelector('.msg')!.textContent).toContain(sentence)
  })
})
