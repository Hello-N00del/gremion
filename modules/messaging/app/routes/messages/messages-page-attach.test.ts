// Sending files from the /messages page: the two entries of the paperclip menu and their pickers, the dialog they
// open for the room that was open, the message row, and what happens to uploads when the page is left.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte'
import userEvent from '@testing-library/user-event'
import { readable } from 'svelte/store'
import { tick } from 'svelte'
import { installDomShims } from '$lib/components/primitives/__tests__/dom-shims'
import { roomStore, selectedRoomId, syncStatus } from '$lib/stores/matrix'
import { FakeXhr, fakeFiles, refused, type Reply } from '$lib/components/messaging/fixtures/upload-fakes'

vi.mock('$app/environment', () => ({ browser: true, building: false, dev: true, version: 'test' }))
vi.mock('$app/stores', () => ({
  page: readable({ data: { session: { user: { id: 'user-1', roles: ['member'] } }, brand: null } }),
}))
vi.mock('$app/state', () => ({
  page: { url: new URL('http://localhost/messages'), data: { brand: null } },
}))
vi.mock('$app/navigation', () => ({ invalidate: () => Promise.resolve() }))
vi.mock('svelte-sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('$lib/components/messaging/shrink-photo', () => ({
  prepareMedia: async (file: File) => ({ file, width: 800, height: 600 }),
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

installDomShims()

const room = (roomId: string, name: string, extra: { archived?: boolean; encrypted?: boolean } = {}) => ({
  roomId, name, unreadCount: 0, lastMessageTs: 0, archived: false, ...extra,
})
const BOARD = room('!vorstand:matrix.test', 'Vorstand')
const FINANCE = room('!finanzen:matrix.test', 'Finanzen', { encrypted: false })
const SECRET = room('!intern:matrix.test', 'Intern', { encrypted: true })
const OLD = room('!altbau:matrix.test', 'Altbau-Initiative', { archived: true })
const BOARD_BASE = `/api/messages/rooms/${encodeURIComponent(BOARD.roomId)}`

let server = fakeFiles()
/** Every click on a hidden file input, with what it offers. */
let pickers: { accept: string; multiple: boolean; input: HTMLInputElement }[] = []

async function open() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/messages/rooms') return { ok: true, json: async () => ({ success: true, data: [BOARD, FINANCE, SECRET, OLD] }) }
      if (init && (url.endsWith('/files') || url.endsWith('/media'))) return server.fetch(url, init)
      if (url.endsWith('/polls')) return { ok: true, status: 200, json: async () => ({ success: true, data: { eventId: '$p' } }) }
      return { ok: true, json: async () => ({ success: true, data: { messages: [] } }) }
    }),
  )
  vi.stubGlobal('EventSource', FakeEventSource)
  const view = render(Page)
  await waitFor(() => expect(FakeEventSource.instances.at(-1)?.onmessage).toBeTruthy())
  await waitFor(() => expect(document.querySelector('.chat-head')).not.toBeNull())
  return view
}

async function flush() {
  for (let i = 0; i < 6; i++) {
    await new Promise((r) => setTimeout(r, 0))
    await tick()
  }
}

/** The room list, to choose another room. */
async function choose(name: string) {
  const list = document.querySelector<HTMLElement>('.room-list')!
  await fireEvent.click(within(list).getByRole('button', { name: new RegExp(name) }))
  await tick()
}

const paperclip = () => screen.queryByRole('button', { name: /^(Anhang hinzufügen|Add attachment)$/ })
const messageRow = () => document.querySelector<HTMLInputElement>('.chat-input input:not([type="file"])')!
const dialog = () => screen.queryByRole('dialog')
const file = (name: string, type = 'image/jpeg') => new File(['abc'], name, { type })

/** Opens the menu and takes the entry; the picker is recorded, no file chooser opens. */
async function pick(entry: string) {
  const user = userEvent.setup()
  await user.click(paperclip()!)
  await waitFor(() => expect(screen.queryByRole('menuitem', { name: entry })).not.toBeNull())
  const before = pickers.length
  await user.click(screen.getByRole('menuitem', { name: entry }))
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
  expect(pickers).toHaveLength(before + 1)
  return pickers.at(-1)!
}

/** What the picker hands over once the person has chosen. */
async function hand(input: HTMLInputElement, files: File[]) {
  Object.defineProperty(input, 'files', { value: files, configurable: true })
  await fireEvent.change(input)
  await flush()
}

async function chooseFiles(files = [file('a.jpg'), file('b.jpg')], entry = 'Foto oder Video') {
  const picker = await pick(entry)
  await hand(picker.input, files)
  return picker
}

async function pressSend() {
  await fireEvent.click(within(dialog()!).getByRole('button', { name: /^(Senden|Send)$/ }))
  await flush()
  while (FakeXhr.open().length) {
    FakeXhr.open()[0]!.ok()
    await flush()
  }
}

beforeEach(() => {
  document.documentElement.lang = 'de'
  document.body.style.pointerEvents = ''
  server = fakeFiles()
  FakeXhr.all = []
  pickers = []
  vi.stubGlobal('XMLHttpRequest', FakeXhr)
  vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function (this: HTMLInputElement) {
    if (this.type === 'file') pickers.push({ accept: this.accept, multiple: this.multiple, input: this })
  })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  FakeEventSource.instances = []
  roomStore.set({})
  selectedRoomId.set(null)
  syncStatus.set('connecting')
  document.documentElement.lang = ''
})

describe('/messages — the paperclip for files', () => {
  it.each([
    ['de', ['Foto oder Video', 'Datei', 'Umfrage']],
    ['en', ['Photo or video', 'File', 'Poll']],
  ])('has three entries in an active room, %s', async (lang, entries) => {
    document.documentElement.lang = lang
    await open()

    await userEvent.setup().click(paperclip()!)

    await waitFor(() => expect(screen.getByRole('menu')).toBeTruthy())
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent?.trim())).toEqual(entries)
  })

  it.each(['Altbau-Initiative', 'Intern'])('is not there in %s', async (name) => {
    await open()

    await choose(name)

    expect(paperclip()).toBeNull()
  })

  it('opens a picker for several photos and videos, inside the click', async () => {
    await open()

    const picker = await pick('Foto oder Video')

    expect(picker.multiple).toBe(true)
    expect(picker.accept.split(',')).toEqual([
      'image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif', 'video/mp4', 'video/webm', 'video/quicktime',
    ])
    expect(dialog()).toBeNull()
  })

  it('opens a picker for one file', async () => {
    await open()

    const picker = await pick('Datei')

    expect([picker.multiple, picker.accept]).toEqual([false, ''])
  })

  it('opens nothing for an empty choice', async () => {
    await open()

    await chooseFiles([])

    expect(dialog()).toBeNull()
  })

  it('takes the same file twice in a row', async () => {
    await open()
    const { input } = await chooseFiles([file('a.jpg')])
    await fireEvent.click(within(dialog()!).getByRole('button', { name: 'Abbrechen' }))
    await fireEvent.click(within(dialog()!).getByRole('button', { name: 'Verwerfen' }))
    await flush()

    expect(input.value).toBe('')
    await chooseFiles([file('a.jpg')])

    expect(within(dialog()!).getByText('a.jpg')).toBeInTheDocument()
  })

  it('still opens the dialog for a poll', async () => {
    await open()
    const user = userEvent.setup()

    await user.click(paperclip()!)
    await waitFor(() => expect(screen.queryByRole('menuitem', { name: 'Umfrage' })).not.toBeNull())
    await user.click(screen.getByRole('menuitem', { name: 'Umfrage' }))

    await waitFor(() => expect(screen.getByRole('dialog', { name: 'Umfrage erstellen' })).toBeInTheDocument())
    expect(pickers).toHaveLength(0)
  })
})

describe('/messages — sending files', () => {
  it('fills the dialog with what stands in the message row, and empties the row after success', async () => {
    await open()
    await fireEvent.input(messageRow(), { target: { value: 'Vom Fest' } })
    await chooseFiles()
    const text = within(dialog()!).getByRole('textbox') as HTMLTextAreaElement
    expect(text.value).toBe('Vom Fest')
    expect(messageRow().value).toBe('Vom Fest')

    await pressSend()

    await waitFor(() => expect(dialog()).toBeNull())
    expect(server.posts.map((p) => p.url)).toEqual([`${BOARD_BASE}/files`])
    expect(JSON.parse(server.posts[0]!.body)).toMatchObject({ text: 'Vom Fest', asFile: false })
    expect(messageRow().value).toBe('')
    await waitFor(() => expect(document.activeElement).toBe(paperclip()))
  })

  it('sends a file as a file', async () => {
    await open()
    await chooseFiles([file('a.pdf', 'application/pdf')], 'Datei')

    await pressSend()

    expect(JSON.parse(server.posts[0]!.body)).toMatchObject({ receipts: ['r-a.pdf'], asFile: true })
  })

  it('keeps the text of the row on cancel', async () => {
    await open()
    await fireEvent.input(messageRow(), { target: { value: 'Vom Fest' } })
    await chooseFiles()

    await fireEvent.click(within(dialog()!).getByRole('button', { name: 'Abbrechen' }))
    await fireEvent.click(within(dialog()!).getByRole('button', { name: 'Verwerfen' }))
    await flush()

    expect(dialog()).toBeNull()
    expect(messageRow().value).toBe('Vom Fest')
    await waitFor(() => expect(document.activeElement).toBe(paperclip()))
  })

  it('keeps the text in the row after Close of an uncertain send', async () => {
    server.replies = [new TypeError('offline')]
    await open()
    await chooseFiles()
    await fireEvent.input(within(dialog()!).getByRole('textbox'), { target: { value: 'Vom Fest' } })
    await pressSend()

    await fireEvent.click(within(dialog()!).getByRole('button', { name: 'Schließen' }))
    await flush()

    expect(dialog()).toBeNull()
    expect(messageRow().value).toBe('Vom Fest')
    expect(server.removals).toHaveLength(0)
  })

  it('stays with the room that was open when the dialog was opened', async () => {
    await open()
    await chooseFiles()

    // as the stream or a link would, behind the open dialog
    await choose('Finanzen')
    expect(dialog()).not.toBeNull()
    await pressSend()

    expect(FakeXhr.all.map((x) => x.url)).toEqual([`${BOARD_BASE}/media`, `${BOARD_BASE}/media`])
    expect(server.posts.map((p) => p.url)).toEqual([`${BOARD_BASE}/files`])
  })

  it('takes the room of the menu, not one selected while the picker was open', async () => {
    await open()
    const picker = await pick('Foto oder Video')
    await choose('Finanzen')

    await hand(picker.input, [file('a.jpg')])
    await pressSend()

    expect(server.posts.map((p) => p.url)).toEqual([`${BOARD_BASE}/files`])
  })
})

describe('/messages — leaving the page with files in the dialog', () => {
  async function leaveAfter(replies: Reply[], { send = true } = {}) {
    server.replies = replies
    const view = await open()
    await chooseFiles()
    if (send) await pressSend()
    else {
      await fireEvent.click(within(dialog()!).getByRole('button', { name: 'Senden' }))
      await flush()
      FakeXhr.open()[0]!.ok()
      await flush()
    }
    view.unmount()
    await flush()
  }

  it('before the send: removes what is uploaded, with keepalive', async () => {
    await leaveAfter([], { send: false })

    expect(server.removals).toEqual([{ url: `${BOARD_BASE}/media`, receipts: ['r-a.jpg'], keepalive: true }])
    expect(server.posts).toHaveLength(0)
  })

  it('after a 403: removes with keepalive', async () => {
    await leaveAfter([refused(403, 'forbidden')])

    expect(server.removals).toEqual([{ url: `${BOARD_BASE}/media`, receipts: ['r-a.jpg', 'r-b.jpg'], keepalive: true }])
  })

  it.each([
    ['while the send runs', 'never' as Reply],
    ['after a lost answer', new TypeError('offline') as Reply],
    ['after a 503', refused(503, 'chat_unavailable') as Reply],
  ])('%s: removes nothing', async (_, reply) => {
    await leaveAfter([reply])

    expect(server.posts).toHaveLength(1)
    expect(server.removals).toHaveLength(0)
  })
})
