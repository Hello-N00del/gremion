/**
 * The dialogs of /messages with the keyboard alone, in real Chromium (the harness of
 * messages-page-position.browser.test.ts). Whatever was pressed, the focus stays inside the open dialog: Escape
 * then closes it, and Tab does not reach the page behind it.
 */
import '$lib/../app.css'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, render } from '@testing-library/svelte'
import { page as vpage, userEvent } from 'vitest/browser'
import { readable } from 'svelte/store'
import { roomStore, selectedRoomId, syncStatus } from '$lib/stores/matrix'

vi.mock('$app/stores', () => ({
  page: readable({ data: { session: { user: { id: 'user-1', roles: ['it-admin'] } }, brand: null } }),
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

interface Answer {
  ok: boolean
  status: number
  json: () => Promise<unknown>
}
const answered = (status: number, body: unknown): Answer => ({ ok: status < 300, status, json: async () => body })
const REFUSED = answered(503, { success: false, error: 'MATRIX_UNAVAILABLE' })

/** The requests that change something. Each waits until the test answers it. */
let sent: Array<{ method: string; url: string; answer: (with_: Answer) => void }> = []

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
async function settle() {
  for (let i = 0; i < 4; i++) await nextFrame()
}
async function until(done: () => boolean, what: string) {
  for (let i = 0; i < 200; i++) {
    if (done()) return
    await nextFrame()
  }
  throw new Error(`still waiting for ${what}`)
}

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')
const buttonIn = (within: ParentNode, name: string) =>
  [...within.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent!.trim() === name)
const button = (name: string) => buttonIn(dialog()!, name)!
/** What has the focus: the name of the button, and whether it is in the dialog. */
const focused = () => [document.activeElement?.textContent?.trim(), !!dialog()?.contains(document.activeElement)]
const looks = (el: Element) => [getComputedStyle(el).opacity, getComputedStyle(el).cursor]

async function press(el: HTMLElement) {
  el.focus()
  await userEvent.keyboard('{Enter}')
  await settle()
}
async function escapeCloses() {
  await userEvent.keyboard('{Escape}')
  await settle()
  expect(dialog()).toBeNull()
}

async function mount(width = 1280) {
  await vpage.viewport(width, 800)
  vi.stubGlobal('EventSource', FakeEventSource)
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      if (url.endsWith('/read')) return answered(200, { success: true })
      if (method !== 'GET') return new Promise<Answer>((answer) => sent.push({ method, url, answer }))
      if (url === '/api/messages/rooms') return answered(200, { success: true, data: [ROOM] })
      if (url === '/api/governance/committees') {
        return answered(200, { success: true, data: [{ id: 'ou-9', name: 'AK Finanzen', wants_matrix_room: false }] })
      }
      if (url.endsWith('/unit')) return answered(200, { success: true, data: { orgUnitId: 'ou-1' } })
      return answered(200, { success: true, data: { messages: [] } })
    }),
  )
  document.body.style.margin = '0'
  const host = document.createElement('div')
  host.style.height = '600px'
  host.style.display = 'flex'
  host.style.flexDirection = 'column'
  document.body.appendChild(host)
  render(Page, { target: host })
  await until(() => !!buttonIn(host, 'Raum erstellen') && !!FakeEventSource.instances.at(-1)?.onmessage, 'the page')
  return host
}

async function openCreate(host: HTMLElement) {
  await press(buttonIn(host, 'Raum erstellen')!)
  await until(() => !!dialog()?.querySelector('option[value="ou-9"]'), 'the list of units')
  await userEvent.selectOptions(dialog()!.querySelector('select')!, 'ou-9')
  await settle()
}
async function openSettings(host: HTMLElement) {
  await until(() => !!buttonIn(host, 'Einstellungen'), 'the room')
  await press(buttonIn(host, 'Einstellungen')!)
  await until(() => !!dialog() && !button('Speichern').disabled, 'the unit of the room')
}

beforeEach(() => {
  sent = []
  document.documentElement.lang = 'de'
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  cleanup()
  document.body.innerHTML = ''
  document.body.style.overflow = ''
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  FakeEventSource.instances = []
  roomStore.set({})
  selectedRoomId.set(null)
  syncStatus.set('connecting')
  document.documentElement.lang = ''
})

describe('the create-room dialog', () => {
  test('keeps the focus while the request runs and after a refusal, and sends one request', async () => {
    const host = await mount()
    await openCreate(host)
    const create = button('Erstellen')

    await press(create)
    await userEvent.keyboard('{Enter}')

    expect(sent).toHaveLength(1)
    expect(focused()).toEqual(['Erstellen', true])
    expect(looks(create)).toEqual(['0.5', 'progress'])

    sent[0]!.answer(REFUSED)
    await settle()

    expect(focused()).toEqual(['Erstellen', true])
    expect(looks(create)[0]).toBe('1')
    await escapeCloses()
  })
})

describe('the room settings', () => {
  test.each(['Archivieren', 'Löschen'])('hand the focus to the question of "%s" and back', async (name) => {
    const host = await mount()
    await openSettings(host)

    await press(button(name))

    expect(focused()).toEqual(['Abbrechen', true])

    await userEvent.keyboard('{Enter}')
    await settle()

    expect(focused()).toEqual([name, true])
    await escapeCloses()
  })

  test('keep the focus while the name is saved and after a refusal; the other actions wait', async () => {
    const host = await mount()
    await openSettings(host)
    const save = button('Speichern')

    await press(save)
    await userEvent.keyboard('{Enter}')

    expect(sent.map((r) => r.method)).toEqual(['PATCH'])
    expect(focused()).toEqual(['Speichern', true])
    expect(looks(save)).toEqual(['0.5', 'progress'])

    for (const name of ['Archivieren', 'Löschen']) await press(button(name))

    expect(buttonIn(dialog()!, 'Bestätigen')).toBeUndefined()
    save.focus()
    sent[0]!.answer(REFUSED)
    await settle()

    expect(focused()).toEqual(['Speichern', true])
    await escapeCloses()
  })

  test.each([
    ['Archivieren', 'POST'],
    ['Löschen', 'DELETE'],
  ])('keep the focus after a refused "%s", and send one request', async (name, method) => {
    const host = await mount()
    await openSettings(host)
    await press(button(name))
    const confirm = button('Bestätigen')

    await press(confirm)
    await userEvent.keyboard('{Enter}')

    expect(sent.map((r) => r.method)).toEqual([method])
    expect(focused()).toEqual(['Bestätigen', true])

    sent[0]!.answer(REFUSED)
    await settle()

    expect(focused()).toEqual(['Bestätigen', true])
    await escapeCloses()
  })
})

// The button that opened the dialog can be gone with what was done: the focus then goes to what is still there.
describe('after a room dialog has closed', () => {
  const heading = () => document.querySelector('.chat-head-name')

  test.each([375, 1280])('the name of an archived room has the focus, at %i px', async (width) => {
    const host = await mount(width)
    if (width < 768) await press([...host.querySelectorAll<HTMLElement>('.room-item')][0]!)
    await openSettings(host)
    await press(button('Archivieren'))
    await press(button('Bestätigen'))

    sent[0]!.answer(answered(200, { success: true }))
    await until(() => dialog() === null, 'the dialog to close')
    await settle()

    expect(document.activeElement).toBe(heading())
  })

  test('the name of the new room has the focus on a phone, where the list has given way to it', async () => {
    const host = await mount(375)
    await openCreate(host)
    await press(button('Erstellen'))

    sent[0]!.answer(answered(201, { success: true, data: { roomId: '!neu:matrix.test' } }))
    await until(() => dialog() === null, 'the dialog to close')
    await settle()

    expect(heading()?.textContent).toBe('AK Finanzen')
    expect(document.activeElement).toBe(heading())
  })

  test.each([375, 1280])('the button for a new room has the focus after a room was deleted, at %i px', async (width) => {
    const host = await mount(width)
    if (width < 768) await press([...host.querySelectorAll<HTMLElement>('.room-item')][0]!)
    await openSettings(host)
    await press(button('Löschen'))
    await press(button('Bestätigen'))

    sent[0]!.answer(answered(200, { success: true }))
    await until(() => dialog() === null, 'the dialog to close')
    await settle()

    expect(document.activeElement).toBe(buttonIn(host, 'Raum erstellen'))
  })
})

describe('the delete step', () => {
  test('keeps the focus inside while the deletion runs, and sends one request', async () => {
    const host = await mount()
    FakeEventSource.instances.at(-1)!.onmessage!({
      data: JSON.stringify({
        nextBatch: 's1',
        rooms: [{
          roomId: ROOM.roomId,
          unreadCount: 0,
          events: [{ eventId: '$m1:matrix.test', sender: '@zwei:matrix.test', senderDisplayName: 'Testperson Zwei', type: 'm.text', body: 'Beitrag', ts: Date.UTC(2026, 0, 15, 8, 0) }],
        }],
      }),
    } as MessageEvent)
    await until(() => !!host.querySelector('.msg-delete'), 'the message')
    await press(host.querySelector<HTMLElement>('.msg-delete')!)
    const confirm = button('Löschen')

    await press(confirm)
    await userEvent.keyboard('{Enter}')

    expect(sent.map((r) => r.method)).toEqual(['DELETE'])
    expect(focused()).toEqual(['Löschen', true])
    expect(looks(confirm)).toEqual(['0.5', 'progress'])

    await userEvent.tab()

    expect(dialog()!.contains(document.activeElement)).toBe(true)
    sent[0]!.answer(answered(200, { success: true }))
    await until(() => dialog() === null, 'the end of the step')
  })
})
