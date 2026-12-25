/**
 * The paperclip menu and the dialog for a new poll on /messages, in real Chromium (Vitest browser mode, the
 * harness of messages-poll-card.browser.test.ts): the menu opens above the message row, the paperclip is a
 * square that shows where the keyboard is, the row keeps its width, the dialog fits a phone held either way,
 * and the focus goes from the paperclip into the dialog and back.
 */
import '$lib/../app.css'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, render } from '@testing-library/svelte'
import { page as vpage, userEvent } from 'vitest/browser'
import { readable } from 'svelte/store'
import { roomStore, selectedRoomId, syncStatus } from '$lib/stores/matrix'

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
  onopen: (() => void) | null = null
  onerror: (() => void) | null = null
  onmessage: ((e: MessageEvent) => void) | null = null
  addEventListener() {}
  close() {}
}

import Page from './+page.svelte'

const ROOM = { roomId: '!vorstand:matrix.test', name: 'Fachschaftenkonferenz Vorstand und Gremien', unreadCount: 0, lastMessageTs: 0, archived: false }

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
async function settle(rounds = 6) {
  for (let i = 0; i < rounds; i++) await nextFrame()
}
const rect = (el: Element) => el.getBoundingClientRect()

// What the app shell puts around the page: the top bar above it and the padding of the main area.
const TOPBAR = 52
const MAIN_PADDING = 16

async function mount(
  width: number,
  height: number,
  { create, below = 0 }: { create?: () => Promise<unknown>; below?: number } = {},
) {
  await vpage.viewport(width, height)
  vi.stubGlobal('EventSource', FakeEventSource)
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (create && init?.method === 'POST' && url.endsWith('/polls')) return create()
      if (url === '/api/messages/rooms') return { ok: true, json: async () => ({ success: true, data: [ROOM] }) }
      return { ok: true, json: async () => ({ success: true, data: { messages: [] } }) }
    }),
  )
  document.body.style.margin = '0'
  const host = document.createElement('div')
  host.style.cssText = `box-sizing: border-box; display: flex; flex-direction: column; margin-top: ${TOPBAR}px; height: ${height - TOPBAR - below}px; padding: ${MAIN_PADDING}px;`
  document.body.appendChild(host)
  render(Page, { target: host })
  let row: HTMLElement | null = null
  for (let i = 0; i < 80 && !row; i++) {
    await nextFrame()
    row = host.querySelector<HTMLElement>('.chat-input')
    // a wide viewport selects the first room by itself; the phone shows the list first
    const open = [...host.querySelectorAll<HTMLElement>('.room-list button')].find((b) => b.textContent?.includes(ROOM.name))
    if (!row && open && width < 768) open.click()
  }
  if (!row) throw new Error('the message row never rendered')
  await settle()
  const paperclip = row.querySelector<HTMLButtonElement>('button[aria-label="Anhang hinzufügen"]')!
  return { host, row, paperclip }
}

const menu = () => document.querySelector<HTMLElement>('[role="menu"]')
// The entry for a poll, the last one of the menu.
const entry = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].at(-1) ?? null
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')
const inDialog = () => !!dialog()?.contains(document.activeElement)
const button = (name: string) =>
  [...dialog()!.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === name)!

/** Tabs forward until the paperclip has the focus. */
async function tabTo(element: Element) {
  for (let i = 0; i < 40; i++) {
    await userEvent.tab()
    if (document.activeElement === element) return
  }
  throw new Error('not reached with the Tab key')
}

beforeEach(() => {
  document.documentElement.lang = 'de'
})
afterEach(() => {
  cleanup()
  document.body.innerHTML = ''
  roomStore.set({})
  selectedRoomId.set(null)
  vi.unstubAllGlobals()
  syncStatus.set('connecting')
  document.documentElement.lang = ''
})

describe.each([
  [375, 667],
  [568, 256],
  [1280, 800],
])('a new poll at %i x %i px', (width, height) => {
  test('has a square paperclip that shows the keyboard focus, and a message row of the same width', async () => {
    const { row, paperclip } = await mount(width, height)

    const box = rect(paperclip)
    expect([box.width, box.height]).toEqual([44, 44])

    await tabTo(paperclip)
    const style = getComputedStyle(paperclip)
    expect([style.outlineStyle, style.outlineWidth]).toEqual(['solid', '2px'])

    const input = row.querySelector('input')!
    const send = row.querySelectorAll('button')[1]!
    const rowStyle = getComputedStyle(row)
    const inner = row.clientWidth - parseFloat(rowStyle.paddingLeft) - parseFloat(rowStyle.paddingRight)
    const gaps = 2 * parseFloat(rowStyle.columnGap)
    expect(Math.abs(rect(input).width - (inner - box.width - rect(send).width - gaps))).toBeLessThanOrEqual(1)
    expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth)
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width)
  })

  test('opens a menu that fits above the paperclip and the text field, with icon and label side by side at the start', async () => {
    const { row, paperclip } = await mount(width, height)

    await userEvent.click(paperclip)
    await settle()

    const box = rect(menu()!)
    expect(box.top).toBeGreaterThanOrEqual(0)
    expect(box.left).toBeGreaterThanOrEqual(0)
    expect(box.right).toBeLessThanOrEqual(width)
    // upwards: it may reach into the row's own padding, never over what is in the row
    expect(box.bottom).toBeLessThanOrEqual(rect(paperclip).top)
    expect(box.bottom).toBeLessThanOrEqual(rect(row.querySelector('input')!).top)

    const item = entry()!
    const style = getComputedStyle(item)
    const icon = item.querySelector('[aria-hidden="true"]')!
    const text = [...item.childNodes].find((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim())!
    const range = document.createRange()
    range.selectNodeContents(text)
    expect(rect(item).height).toBeGreaterThanOrEqual(44)
    expect(Math.abs(rect(icon).left - rect(item).left - parseFloat(style.paddingLeft))).toBeLessThanOrEqual(1)
    const space = range.getBoundingClientRect().left - rect(icon).right
    expect(Math.abs(space - parseFloat(style.columnGap))).toBeLessThanOrEqual(1)
    // the icon stands beside the label, not above it
    const label = range.getBoundingClientRect()
    expect(Math.abs((rect(icon).top + rect(icon).bottom) / 2 - (label.top + label.bottom) / 2)).toBeLessThanOrEqual(2)
  })

  test('takes the focus into the dialog and back to the paperclip with the keyboard', async () => {
    const { paperclip } = await mount(width, height)
    await tabTo(paperclip)

    await userEvent.keyboard('{Enter}')
    await settle()
    await userEvent.keyboard('{End}')
    expect(document.activeElement).toBe(entry())
    await userEvent.keyboard('{Enter}')
    await settle(20)

    expect(menu()).toBeNull()
    expect(inDialog()).toBe(true)
    expect(document.activeElement?.tagName).toBe('INPUT')

    await userEvent.keyboard('{Escape}')
    await settle(20)
    expect(dialog()).toBeNull()
    expect(document.activeElement).toBe(paperclip)
    // neither the menu nor the dialog leaves the page locked
    expect([document.body.style.overflow, document.body.style.pointerEvents]).toEqual(['', ''])
  })

  test('does the same with the pointer, and the dialog fits with its buttons in reach', async () => {
    const { paperclip } = await mount(width, height)

    await userEvent.click(paperclip)
    await settle()
    await userEvent.click(entry()!)
    await settle(20)

    expect(inDialog()).toBe(true)
    const box = rect(dialog()!)
    expect(box.top).toBeGreaterThanOrEqual(0)
    expect(box.left).toBeGreaterThanOrEqual(0)
    expect(box.right).toBeLessThanOrEqual(width)
    expect(box.bottom).toBeLessThanOrEqual(height)
    expect(dialog()!.scrollWidth).toBeLessThanOrEqual(dialog()!.clientWidth)

    for (const name of ['Erstellen', 'Abbrechen']) {
      const one = button(name)
      one.scrollIntoView({ block: 'nearest' })
      const at = rect(one)
      expect(at.height).toBeGreaterThanOrEqual(44)
      expect(document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2)?.closest('button')).toBe(one)
    }
    // the pointer works right after the menu has gone
    await userEvent.click(button('Abbrechen'))
    await settle(20)
    expect(dialog()).toBeNull()
    expect(document.activeElement).toBe(paperclip)
    expect([document.body.style.overflow, document.body.style.pointerEvents]).toEqual(['', ''])
  })
})

test('shows that the create button waits while the poll is sent', async () => {
  const { paperclip } = await mount(375, 667, { create: () => new Promise(() => {}) })
  await userEvent.click(paperclip)
  await settle()
  await userEvent.click(entry()!)
  await settle(20)
  await userEvent.fill(dialog()!.querySelector('input')!, 'Wann?')
  await userEvent.fill(dialog()!.querySelector('textarea')!, 'Montag\nDienstag')
  const create = button('Erstellen')
  expect(getComputedStyle(create).opacity).toBe('1')

  await userEvent.click(create)
  await settle()

  expect([getComputedStyle(create).opacity, getComputedStyle(create).cursor]).toEqual(['0.5', 'progress'])
  expect(document.activeElement).toBe(create)
})

// Under the chat of a phone there can be more than the padding, an inset for the home bar for example.
test.each([
  [375, 667],
  [1280, 800],
])('opens the menu upwards also with room under the row, at %i x %i px', async (width, height) => {
  const { paperclip } = await mount(width, height, { below: 120 })

  await userEvent.click(paperclip)
  await settle()

  expect(rect(menu()!).bottom).toBeLessThanOrEqual(rect(paperclip).top)
})
