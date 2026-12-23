/**
 * The floating call card on a short window: a phone held sideways (real Chromium, compiled app.css; issue 240).
 *
 * The title bar holds Dock, Full screen and End call, so the card has to fit the window when it opens, after a drag and
 * after the window changes size. Where it fits already (a desktop), the frame stays 256 px high in its old place.
 */
import '$lib/../app.css'
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, render } from '@testing-library/svelte'
import { page as vpage } from 'vitest/browser'
import { callStore, endCall, setExpanded, startRoomCall } from '$lib/stores/call-store.svelte'
import VideoCallPip from './VideoCallPip.svelte'

// The component reads `$env/dynamic/public` at module load. No app is running here to provide it, so give it an empty one.
vi.hoisted(() => {
  ;(globalThis as { __sveltekit_dev?: { env: Record<string, string> } }).__sveltekit_dev ??= { env: {} }
})
// The frame must not load anything here: same URL shape, but it stays a blank page.
vi.mock('./page-origin', () => ({ pageOrigin: () => 'about:blank#' }))

const ROOM = '!room:platform.example.org'
const CREDS = {
  userId: '@user:platform.example.org',
  matrixBaseUrl: 'https://platform.example.org',
  openidToken: { access_token: 't', token_type: 'Bearer', matrix_server_name: 'platform.example.org', expires_in: 60 },
}

let credentialsArrive = true
let measured = 0

beforeEach(() => {
  credentialsArrive = true
  document.documentElement.lang = 'de'
  // endCall() keeps the dragged position, so every test starts from the default one.
  callStore.pipPosition = { x: 24, y: 24 }
  const realFetch = window.fetch.bind(window)
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input)
    if (!url.startsWith('/api/video/')) return realFetch(input, init)
    if (!credentialsArrive) return new Promise<Response>(() => {})
    return Promise.resolve(new Response(JSON.stringify(CREDS), { headers: { 'content-type': 'application/json' } }))
  })
})
afterEach(() => {
  endCall()
  cleanup()
  vi.unstubAllGlobals()
})
afterAll(() => {
  // A guard that measured nothing passes vacuously.
  if (measured === 0) throw new Error('short viewport call card suite measured nothing')
})

const card = () => document.querySelector<HTMLElement>('[role="dialog"]')!
const height = (selector: string) => card().querySelector<HTMLElement>(selector)!.getBoundingClientRect().height

async function viewport(width: number, windowHeight: number) {
  await vpage.viewport(width, windowHeight)
  await vi.waitFor(() => expect([window.innerWidth, window.innerHeight]).toEqual([width, windowHeight]))
}

async function openCall(selector = 'iframe') {
  render(VideoCallPip, { props: { user: { name: 'Test Person' } as never } })
  startRoomCall(ROOM, 'Testraum')
  return vi.waitFor(() => {
    const el = document.querySelector<HTMLElement>(`[role="dialog"] ${selector}`)
    if (!el) throw new Error(`no ${selector} yet`)
    return el
  })
}

/** Drags the floating card by its title. A synthetic pointer cannot be captured, so capture is stubbed. */
function drag(dx: number, dy: number) {
  card().setPointerCapture = () => {}
  const handle = card().querySelector<HTMLElement>('.call-head-grab .call-head-title')!
  const at = (type: string, clientX: number, clientY: number) =>
    handle.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX, clientY }))
  at('pointerdown', 0, 0)
  at('pointermove', dx, dy)
  at('pointerup', dx, dy)
}

/** The edges of the element that are outside the window; empty when it lies inside. */
function outside(el: Element): string[] {
  const r = el.getBoundingClientRect()
  const edges: string[] = []
  if (r.left < -0.5) edges.push(`left ${r.left}`)
  if (r.top < -0.5) edges.push(`top ${r.top}`)
  if (r.right > window.innerWidth + 0.5) edges.push(`right ${r.right} of ${window.innerWidth}`)
  if (r.bottom > window.innerHeight + 0.5) edges.push(`bottom ${r.bottom} of ${window.innerHeight}`)
  return edges
}

function uncovered(el: Element): boolean {
  const r = el.getBoundingClientRect()
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
  return hit !== null && el.contains(hit)
}

/** The whole card is inside the window, and every title-bar button can be reached. */
async function expectCardInWindow() {
  await vi.waitFor(() => {
    expect(outside(card()), 'card edges outside the window').toEqual([])
    const buttons = [...card().querySelectorAll('.call-head button')]
    expect(buttons.length, 'Dock, Full screen and End call at least').toBeGreaterThanOrEqual(3)
    for (const button of buttons) {
      const name = button.getAttribute('aria-label')
      expect(outside(button), `${name}: edges outside the window`).toEqual([])
      expect(uncovered(button), `${name}: not covered`).toBe(true)
    }
  })
  measured++
}

/** Records whether the frame ever leaves the document: a moved or remounted iframe reloads and ends the call. */
function watchRemoval(frame: Element) {
  let removed = false
  const note = (records: MutationRecord[]) => {
    removed ||= records.some((record) => [...record.removedNodes].some((node) => node.contains(frame)))
  }
  const observer = new MutationObserver(note)
  observer.observe(document.body, { childList: true, subtree: true })
  return () => {
    note(observer.takeRecords())
    observer.disconnect()
    return removed
  }
}

describe('the floating call card on a phone held sideways', () => {
  for (const [width, windowHeight] of [
    [568, 256],
    [900, 294],
  ]) {
    test(`${width} x ${windowHeight}: opens with the whole card inside the window`, async () => {
      await viewport(width, windowHeight)
      await openCall()
      await expectCardInWindow()
      expect(height('.call-iframe'), 'the frame is shortened, not hidden').toBeGreaterThanOrEqual(120)
    })

    test(`${width} x ${windowHeight}: while connecting the whole card is inside the window`, async () => {
      credentialsArrive = false
      await viewport(width, windowHeight)
      await openCall('.call-placeholder')
      await expectCardInWindow()
      expect(height('.call-placeholder'), 'the placeholder is shortened, not hidden').toBeGreaterThanOrEqual(120)
    })

    test(`${width} x ${windowHeight}: stays inside the window after a drag up and a drag down`, async () => {
      await viewport(width, windowHeight)
      await openCall()
      drag(-10000, -10000)
      // The default place is 24px from the right: both controls fail if the drag never reached the card.
      await vi.waitFor(() => expect(card().getBoundingClientRect().left, 'control: dragged left').toBeLessThan(16))
      await expectCardInWindow()
      drag(10000, 10000)
      await vi.waitFor(() =>
        expect(window.innerWidth - card().getBoundingClientRect().right, 'control: dragged right').toBeLessThan(16),
      )
      await expectCardInWindow()
    })
  }

  test('a position stored upright is brought back inside when the card opens sideways', async () => {
    const windowHeightSideways = 294
    await viewport(900, windowHeightSideways)
    callStore.pipPosition = { x: 24, y: 535 }
    await openCall()
    await expectCardInWindow()
    expect(callStore.pipPosition.y, 'the stored position is brought back too').toBeLessThan(windowHeightSideways)
  })

  test('turned from upright to sideways: the card comes back inside and the frame is not remounted', async () => {
    await viewport(426, 844)
    const frame = await openCall()
    drag(0, -10000)
    await vi.waitFor(() => expect(card().getBoundingClientRect().top, 'control: dragged to the top').toBeLessThan(16))
    const removedMeanwhile = watchRemoval(frame)

    await viewport(900, 294)
    await expectCardInWindow()

    expect(removedMeanwhile()).toBe(false)
    expect(frame.isConnected).toBe(true)
    expect(card().querySelector('iframe')).toBe(frame)
  })

  test('turned while docked: the docked view is as before, and the card is inside after minimising', async () => {
    await viewport(426, 844)
    const frame = await openCall()
    drag(0, -10000)
    setExpanded(true)
    await vi.waitFor(() => expect(card().classList.contains('call-expanded')).toBe(true))
    const removedMeanwhile = watchRemoval(frame)

    await viewport(900, 294)
    const docked = card().getBoundingClientRect()
    expect([docked.top, docked.right, docked.bottom, docked.width]).toEqual([0, 900, 294, 380])

    setExpanded(false)
    await vi.waitFor(() => expect(card().classList.contains('call-active')).toBe(true))
    await expectCardInWindow()
    expect(removedMeanwhile()).toBe(false)
    expect(card().querySelector('iframe')).toBe(frame)
  })

  test('568 x 40, too small for the card: the title bar stays at the top edge of the window', async () => {
    await viewport(568, 40)
    await openCall()
    await vi.waitFor(() => {
      const bar = card().querySelector('.call-head')!.getBoundingClientRect()
      expect(bar.top).toBeGreaterThanOrEqual(0)
      expect(bar.top).toBeLessThan(window.innerHeight)
    })
    measured++
  })
})

describe('the floating call card where it fits already (control)', () => {
  for (const [width, windowHeight] of [
    [1280, 800],
    [1280, 360],
  ]) {
    test(`${width} x ${windowHeight}: frame 256 px high, 24 px from the right and the bottom`, async () => {
      await viewport(width, windowHeight)
      await openCall()
      await expectCardInWindow()
      expect(height('.call-iframe')).toBe(256)
      const box = card().getBoundingClientRect()
      expect([box.width, window.innerWidth - box.right, window.innerHeight - box.bottom]).toEqual([320, 24, 24])
      expect(callStore.pipPosition).toEqual({ x: 24, y: 24 })
    })
  }
})
