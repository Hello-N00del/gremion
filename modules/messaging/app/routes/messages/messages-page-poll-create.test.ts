// Creating a poll from the /messages page: the paperclip opens a menu, its entry opens the dialog for the room
// that was open. The sync stream is a fake EventSource that the test feeds by hand.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte'
import userEvent from '@testing-library/user-event'
import { readable } from 'svelte/store'
import { tick } from 'svelte'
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
const ENCRYPTED = room('!intern:matrix.test', 'Intern', { encrypted: true })
const OLD = room('!altbau:matrix.test', 'Altbau-Initiative', { archived: true })

async function open(rooms = [BOARD, FINANCE, ENCRYPTED, OLD]) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/messages/rooms') return { ok: true, json: async () => ({ success: true, data: rooms }) }
    if (init?.method === 'POST' && url.endsWith('/polls')) {
      return { ok: true, status: 200, json: async () => ({ success: true, data: { eventId: '$poll:matrix.test' } }) }
    }
    return { ok: true, json: async () => ({ success: true, data: { messages: [] } }) }
  })
  vi.stubGlobal('fetch', fetchMock)
  vi.stubGlobal('EventSource', FakeEventSource)
  render(Page)
  await waitFor(() => expect(FakeEventSource.instances.at(-1)?.onmessage).toBeTruthy())
  await waitFor(() => expect(document.querySelector('.chat-head')).not.toBeNull())
  return fetchMock
}

/** The room list, to choose another room. */
async function choose(name: string) {
  const list = document.querySelector<HTMLElement>('.room-list')!
  await fireEvent.click(within(list).getByRole('button', { name: new RegExp(name) }))
  await tick()
}

const paperclip = () => screen.queryByRole('button', { name: /^(Anhang hinzufügen|Add attachment)$/ })
const entry = () => screen.queryByRole('menuitem', { name: /^(Umfrage|Poll)$/ })
const dialog = () => screen.queryByRole('dialog', { name: /^(Umfrage erstellen|Create poll)$/ })
const pollPosts = (fetchMock: Awaited<ReturnType<typeof open>>) =>
  fetchMock.mock.calls.filter(([url, init]) => init?.method === 'POST' && url.endsWith('/polls'))

async function openDialog() {
  const user = userEvent.setup()
  await user.click(paperclip()!)
  await waitFor(() => expect(entry()).not.toBeNull())
  await user.click(entry()!)
  await waitFor(() => expect(dialog()).not.toBeNull())
  await waitFor(() => expect(dialog()!.contains(document.activeElement)).toBe(true))
  return user
}

async function fillAndCreate() {
  await fireEvent.input(screen.getByRole('textbox', { name: 'Frage' }), { target: { value: 'Wann?' } })
  await fireEvent.input(screen.getByRole('textbox', { name: 'Antworten' }), { target: { value: 'Montag\nDienstag' } })
  await fireEvent.click(screen.getByRole('button', { name: 'Erstellen' }))
}

beforeEach(() => {
  document.documentElement.lang = 'de'
  document.body.style.pointerEvents = ''
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  FakeEventSource.instances = []
  roomStore.set({})
  selectedRoomId.set(null)
  syncStatus.set('connecting')
  document.documentElement.lang = ''
})

describe('/messages — the paperclip', () => {
  it('opens a menu with the entry for a poll, by click', async () => {
    await open()
    const user = userEvent.setup()
    expect(paperclip()).toHaveAttribute('aria-haspopup', 'menu')

    await user.click(paperclip()!)

    await waitFor(() => expect(screen.getByRole('menu')).toBeTruthy())
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent?.trim())).toEqual(['Foto oder Video', 'Datei', 'Umfrage'])
    // the dialog is not opened by the paperclip itself
    expect(dialog()).toBeNull()
  })

  it.each(['{Enter}', ' '])('opens it with the keyboard, %s, and the entry opens the dialog', async (key) => {
    await open()
    const user = userEvent.setup()
    paperclip()!.focus()

    await user.keyboard(key)
    // the menu moves the focus to its first entry a moment after it is there, and takes no key before that
    await waitFor(() => expect(document.activeElement).toBe(screen.getAllByRole('menuitem')[0]))
    // the entry for a poll is the last one
    await user.keyboard('{End}')
    await waitFor(() => expect(document.activeElement).toBe(entry()))
    await user.keyboard('{Enter}')

    await waitFor(() => expect(dialog()).not.toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Frage' })))
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('speaks English on an English page', async () => {
    document.documentElement.lang = 'en'
    await open()
    await openDialog()

    expect(screen.getByRole('dialog', { name: 'Create poll' })).toBeInTheDocument()
  })

  it('is there in an active room that is not known to be encrypted', async () => {
    await open()
    expect(paperclip()).not.toBeNull()

    await choose('Finanzen')
    expect(paperclip()).not.toBeNull()
  })

  it('is not there in an encrypted room, where the message field stays', async () => {
    await open()

    await choose('Intern')

    expect(paperclip()).toBeNull()
    expect(document.querySelector('.chat-input input')).not.toBeNull()
  })

  it('is not there in an archived room', async () => {
    await open()

    await choose('Altbau-Initiative')

    expect(paperclip()).toBeNull()
  })
})

describe('/messages — the dialog for a new poll', () => {
  it.each([
    ['Escape', async (user: ReturnType<typeof userEvent.setup>) => user.keyboard('{Escape}')],
    ['Cancel', async (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole('button', { name: 'Abbrechen' }))],
  ])('gives the focus back to the paperclip after %s', async (_, leave) => {
    await open()
    const user = await openDialog()

    await leave(user)

    await waitFor(() => expect(dialog()).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(paperclip()))
  })

  it('creates the poll in the room that was open, closes, and gives the focus back', async () => {
    const fetchMock = await open()
    await openDialog()

    await fillAndCreate()

    await waitFor(() => expect(dialog()).toBeNull())
    expect(pollPosts(fetchMock).map(([url]) => url)).toEqual([`/api/messages/rooms/${encodeURIComponent(BOARD.roomId)}/polls`])
    await waitFor(() => expect(document.activeElement).toBe(paperclip()))
  })

  it.each([
    ['another room', 'Finanzen'],
    ['an archived room', 'Altbau-Initiative'],
  ])('keeps its room when %s is selected meanwhile', async (_, other) => {
    const fetchMock = await open()
    await openDialog()

    // as the stream or a link would, behind the open dialog
    await choose(other)
    expect(dialog()).not.toBeNull()
    await fillAndCreate()

    await waitFor(() => expect(pollPosts(fetchMock)).toHaveLength(1))
    expect(pollPosts(fetchMock)[0]![0]).toBe(`/api/messages/rooms/${encodeURIComponent(BOARD.roomId)}/polls`)
  })
})
