/**
 * Issue 240: on a phone held sideways a dialog must fit the window, and its title and buttons must be
 * reachable. Real Chromium (Vitest browser mode), the same harness as login-legal-footer.browser.test.ts.
 *
 * Covered: the shared dialog, the calendar's event dialog built on it, and the two board dialogs with their
 * own markup (CardEditor, PromoteDialog), through the module overlay import paths. Headless Chromium has no safe-area insets and no browser bars,
 * so insets and the difference between dvh and vh are not measured here.
 */
import '../../../../app.css'
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, render } from '@testing-library/svelte'
import { createRawSnippet } from 'svelte'
import { page as vpage } from 'vitest/browser'
import Dialog from './dialog.svelte'
import CardEditor from '$lib/components/board/CardEditor.svelte'
import PromoteDialog from '$lib/components/board/PromoteDialog.svelte'
import CreateEventDialog from '$lib/components/calendar/CreateEventDialog.svelte'
import type { CardView, MemberOption, StackOption } from '$lib/components/board/types'

/** The smallest wanted phone held sideways, and the usual one. */
const SHORT = [
  { w: 568, h: 256 },
  { w: 900, h: 294 }
]

const MEMBERS: MemberOption[] = [{ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Anna Adler' }]
const STACKS: StackOption[] = [
  { id: 's1', name: 'Offen', end: 1 },
  { id: 's2', name: 'Erledigt', end: 0 }
]
const CARD: CardView = {
  id: 'c1',
  stack_id: 's1',
  title: 'Plakate drucken',
  description: 'DIN A2, 40 Stück',
  due_date: '2026-12-01',
  label: null,
  sort_order: 0,
  protocol_action_item_id: null,
  created_by: null,
  created_at: new Date('2026-11-01T10:00:00Z'),
  assignee_name: 'Anna Adler',
  assignee_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  is_mine: false
}

let asserted = 0

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))

async function viewport(w: number, h: number) {
  await vpage.viewport(w, h)
  expect(window.innerWidth, 'control: viewport width').toBe(w)
  expect(window.innerHeight, 'control: viewport height').toBe(h)
}

function one<T extends Element = HTMLElement>(selector: string): T {
  const el = document.querySelector<T>(selector)
  if (!el) throw new Error(`${selector} not found`)
  return el
}

function openShared(fillerPx: number) {
  const children = createRawSnippet(() => ({
    render: () =>
      `<div><h2 data-title>Titel des Dialogs</h2><div style="height:${fillerPx}px">Inhalt</div><button type="button" data-last>Speichern</button></div>`
  }))
  render(Dialog, { open: true, 'aria-label': 'Titel des Dialogs', children })
}

function openCardEditor() {
  render(CardEditor, { boardId: 'b1', card: CARD, members: MEMBERS, stacks: STACKS, onclose: () => {}, onsaved: () => {} })
}

async function openPromote(count: number) {
  const items = Array.from({ length: count }, (_, i) => ({
    id: `item-${i}`,
    text: `Aufgabe ${i + 1}`,
    assignee_name: null,
    due_date: null,
    meeting_date: '2026-11-01'
  }))
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify({ data: items }), { status: 200 }))
  )
  render(PromoteDialog, { boardId: 'b1', onclose: () => {}, onpromoted: () => {} })
  await vi.waitFor(() => expect(document.querySelectorAll('.promote-row')).toHaveLength(count))
  await nextFrame()
}

/** The whole box lies inside the window. */
function expectInWindow(el: Element, what: string) {
  const r = el.getBoundingClientRect()
  expect.soft(r.top, `${what}: top`).toBeGreaterThanOrEqual(-0.5)
  expect.soft(r.left, `${what}: left`).toBeGreaterThanOrEqual(-0.5)
  expect.soft(r.bottom, `${what}: bottom (window height ${window.innerHeight})`).toBeLessThanOrEqual(window.innerHeight + 0.5)
  expect.soft(r.right, `${what}: right (window width ${window.innerWidth})`).toBeLessThanOrEqual(window.innerWidth + 0.5)
}

/** Visible in the window and not covered by anything at its centre. */
function expectUncovered(el: HTMLElement, what: string) {
  expectInWindow(el, what)
  const r = el.getBoundingClientRect()
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
  expect.soft(hit !== null && el.contains(hit), `${what}: covered or cut off, hit ${hit?.tagName}.${hit?.getAttribute('class')}`).toBe(true)
}

/**
 * scrollIntoView also moves a box with overflow: hidden, which a finger cannot. So every such ancestor must
 * still be at the top afterwards.
 */
async function expectScrollsIntoView(el: HTMLElement, what: string) {
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  await nextFrame()
  expectUncovered(el, what)
  for (let box = el.parentElement; box; box = box.parentElement) {
    if (!['hidden', 'clip'].includes(getComputedStyle(box).overflowY)) continue
    expect.soft(box.scrollTop, `${what}: only reachable by scrolling ${box.tagName}.${box.getAttribute('class')}, which hides its overflow`).toBe(0)
  }
}

/** A dialog with its own markup is limited to the height its padded backdrop leaves. */
function expectInsideBackdropPadding(dialog: Element, backdrop: Element) {
  const d = dialog.getBoundingClientRect()
  const b = backdrop.getBoundingClientRect()
  const cs = getComputedStyle(backdrop)
  const pad = {
    top: parseFloat(cs.paddingTop),
    right: parseFloat(cs.paddingRight),
    bottom: parseFloat(cs.paddingBottom),
    left: parseFloat(cs.paddingLeft)
  }
  for (const side of ['top', 'right', 'bottom', 'left'] as const) {
    expect.soft(pad[side], `backdrop keeps its 20px padding (${side})`).toBeGreaterThanOrEqual(20)
  }
  expect.soft(d.top, 'dialog top inside the backdrop padding').toBeGreaterThanOrEqual(b.top + pad.top - 0.5)
  expect.soft(d.left, 'dialog left inside the backdrop padding').toBeGreaterThanOrEqual(b.left + pad.left - 0.5)
  expect.soft(d.bottom, 'dialog bottom inside the backdrop padding').toBeLessThanOrEqual(b.bottom - pad.bottom + 0.5)
  expect.soft(d.right, 'dialog right inside the backdrop padding').toBeLessThanOrEqual(b.right - pad.right + 0.5)
}

beforeEach(() => {
  document.documentElement.lang = 'de'
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})
afterAll(() => {
  // A guard that asserted nothing passes vacuously.
  if (asserted === 0) throw new Error('dialog-short-viewport: zero cells asserted (vacuous guard)')
})

describe('the shared dialog on a short window', () => {
  test.each(SHORT)('$w x $h: tall content stays inside the window and scrolls', async ({ w, h }) => {
    await viewport(w, h)
    openShared(600)
    await nextFrame()
    asserted++

    const dialog = one('[role="dialog"]')
    expectInWindow(dialog, 'dialog')
    const box = dialog.getBoundingClientRect()
    expect.soft(box.top, 'a margin above the dialog').toBeGreaterThan(0)
    expect.soft(box.bottom, 'a margin below the dialog').toBeLessThan(window.innerHeight)
    expect.soft(dialog.scrollWidth, 'no sideways scrolling').toBeLessThanOrEqual(dialog.clientWidth)

    await expectScrollsIntoView(one('[data-last]'), 'last button')
    await expectScrollsIntoView(one('[data-title]'), 'title')
  })
})

describe('CardEditor on a short window', () => {
  test.each(SHORT)('$w x $h: fits the padded backdrop, head stays, last button scrolls into view', async ({ w, h }) => {
    await viewport(w, h)
    openCardEditor()
    await nextFrame()
    asserted++

    const dialog = one('.dialog')
    expectInWindow(dialog, 'dialog')
    expectInsideBackdropPadding(dialog, one('.dialog-backdrop'))

    const buttons = document.querySelectorAll<HTMLElement>('.dialog button')
    expect(buttons[buttons.length - 1].textContent?.trim(), 'control: the last button').toBe('Abbrechen')
    await expectScrollsIntoView(buttons[buttons.length - 1], 'last button')
    expectUncovered(one('#card-editor-title'), 'title')
    expectUncovered(one('.dlg-close'), 'close button')
  })
})

describe('PromoteDialog on a short window', () => {
  // Regression cells: its 80vh limit already fits these two sizes; it must keep fitting.
  test.each(SHORT)('$w x $h: fits the padded backdrop, head stays, last button scrolls into view', async ({ w, h }) => {
    await viewport(w, h)
    await openPromote(14)
    asserted++

    const dialog = one('.dialog')
    expectInWindow(dialog, 'dialog')
    expectInsideBackdropPadding(dialog, one('.dialog-backdrop'))

    const buttons = document.querySelectorAll<HTMLElement>('.promote-row button')
    expect(buttons, 'control: one take-over button per task').toHaveLength(14)
    await expectScrollsIntoView(buttons[buttons.length - 1], 'last button')
    expectUncovered(one('.dialog-head h3'), 'title')
    expectUncovered(one('.dlg-close'), 'close button')
  })
})

/** Whether the scroll lock of the open dialog swallows this gesture on `target`. */
function swallowed(target: Element, type: 'wheel' | 'touchmove'): boolean {
  const init = { bubbles: true, cancelable: true }
  const event = type === 'wheel' ? new WheelEvent(type, { ...init, deltaY: 40 }) : new TouchEvent(type, init)
  target.dispatchEvent(event)
  return event.defaultPrevented
}

// scrollIntoView works whatever the page does with a finger or a wheel, so the gestures are checked apart.
describe('the shared dialog scrolls under a finger and a wheel', () => {
  test.each(['wheel', 'touchmove'] as const)('%s: passes inside a tall dialog, not on the page behind it', async (type) => {
    await viewport(568, 256)
    openShared(600)
    await nextFrame()
    asserted++

    expect.soft(swallowed(one('[data-title]'), type), 'inside the dialog').toBe(false)
    expect.soft(swallowed(one('[role="dialog"]'), type), 'on the dialog itself').toBe(false)
    expect.soft(swallowed(document.body, type), 'behind the dialog').toBe(true)
  })

  test.each(['wheel', 'touchmove'] as const)('%s: a dialog with nothing to scroll keeps the page still', async (type) => {
    await viewport(1280, 800)
    openShared(40)
    await nextFrame()
    asserted++

    expect(swallowed(one('[data-title]'), type)).toBe(true)
  })
})

describe('the event dialog on a short window', () => {
  test.each(SHORT)('$w x $h: only the form body scrolls, and it takes a gesture', async ({ w, h }) => {
    await viewport(w, h)
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ data: [] }), { status: 200 })))
    render(CreateEventDialog, { open: true, onClose: () => {} })
    await nextFrame()
    asserted++

    const dialog = one('[role="dialog"]')
    const body = one('.ce-body')
    expectInWindow(dialog, 'dialog')
    expect.soft(body.scrollHeight, 'control: the form is taller than its row').toBeGreaterThan(body.clientHeight)
    expect.soft(dialog.scrollHeight, 'no second scrollbar around the body').toBeLessThanOrEqual(dialog.clientHeight)
    expect.soft(swallowed(body, 'wheel'), 'wheel over the body').toBe(false)
    expect.soft(swallowed(body, 'touchmove'), 'finger on the body').toBe(false)

    const buttons = dialog.querySelectorAll<HTMLElement>('button')
    expectUncovered(buttons[buttons.length - 1], 'save button')
    expectUncovered(one('[role="dialog"] h2'), 'title')
  })
})

/** The given width, only as tall as its content, centred. How the width is set is left open. */
function expectUnchanged(dialog: HTMLElement, width: number) {
  const r = dialog.getBoundingClientRect()
  expect(r.width, 'width').toBeCloseTo(width, 0)
  expect(dialog.scrollHeight, 'nothing to scroll').toBeLessThanOrEqual(dialog.clientHeight)
  expect(Math.abs((r.top + r.bottom) / 2 - window.innerHeight / 2), 'vertically centred').toBeLessThanOrEqual(1)
}

describe('control at 1280x800: a short dialog keeps its size', () => {
  test('the shared dialog', async () => {
    await viewport(1280, 800)
    openShared(40)
    await nextFrame()
    asserted++

    const dialog = one('[role="dialog"]')
    // max-w-lg, 32rem.
    expectUnchanged(dialog, 32 * parseFloat(getComputedStyle(document.documentElement).fontSize))
    const cs = getComputedStyle(dialog)
    const around = [cs.borderTopWidth, cs.paddingTop, cs.paddingBottom, cs.borderBottomWidth]
    const content = dialog.firstElementChild as HTMLElement
    expect(dialog.offsetHeight, 'as tall as its content').toBe(content.offsetHeight + around.reduce((sum, side) => sum + parseFloat(side), 0))
  })

  test('PromoteDialog with one task', async () => {
    await viewport(1280, 800)
    await openPromote(1)
    asserted++

    const dialog = one('.dialog')
    expectUnchanged(dialog, 540)
    expect(dialog.getBoundingClientRect().height, 'as tall as its content, well under the window').toBeLessThan(400)
  })
})
