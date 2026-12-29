/**
 * The messaging module's TopBar parts in real Chromium (TASK-205b, UX-071a.6; TASK-208's slot contract).
 *
 * The real slot components (Matrix chip, live-call indicator, notification bell) are mounted through
 * AppShell's topbarModules, the way routes/+layout.svelte composes them. Asserted, in order:
 *   - at desktop width all three parts render in their wrappers; the live-call indicator only while a call runs;
 *   - below 768 px the chips are hidden (they live in the drawer) while the live-call indicator and the bell
 *     are kept, the bell's target at least the shell control size (44 CSS px);
 *   - in the column bar (768 px and up) a running call stays whole whatever else the bar holds, and the chips are
 *     shown whole or not at all;
 *   - the bell opens a popover whose width is min(348px, 100vw - 32px): 348 px on a desktop, never past a
 *     320 px viewport; opening it marks nothing read (no request is made); Escape closes it and returns focus.
 */
import '$lib/../app.css'
import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/svelte'
import { page as vpage, userEvent } from 'vitest/browser'
import Fixture from './fixtures/MessagingShellFixture.svelte'
import { FIXTURE_NAV, nextFrame } from '$lib/components/layout/fixtures/shell-harness'
import { NAV_CLASS_EXPANDED, NAV_CONTROL_SIZE } from '$lib/components/layout/nav-constants'
import { TOPBAR_SLOT_BELOW_RAIL } from '$lib/components/layout/topbar-slot'
import { callStore } from '$lib/stores/call-store.svelte'
import slot from '$lib/modules/slots/messaging.slot'

const pageState = vi.hoisted(() => ({ url: new URL('http://localhost/members'), data: {} as Record<string, unknown> }))
vi.mock('$app/state', () => ({ page: pageState }))
// the slot also imports the call picture-in-picture, a byte-equal copy that still reads `$env/dynamic/public`
// at module load (K3 conversion deferred to TASK-032, R29-I5); this suite never renders it, so the component is
// stubbed rather than mocking `$env/dynamic/*` in new code (kit-3 rule K3)
vi.mock('$lib/components/VideoCallPip.svelte', () => ({ default: function VideoCallPipStub() {} }))

const COUNTS = { approvals: 0, liveVotes: 0, unread: 3 }

async function mount(width: number, unread = 3) {
  await vpage.viewport(width, 800)
  pageState.data = { counts: { ...COUNTS, unread } }
  const r = render(Fixture, { props: { nav: FIXTURE_NAV, activeHref: '/members', counts: { ...COUNTS, unread } } })
  await nextFrame()
  return r
}

const $ = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel)
const visible = (el: Element | null) => {
  if (!el) return false
  const cs = getComputedStyle(el)
  return cs.display !== 'none' && cs.visibility !== 'hidden' && el.getClientRects().length > 0
}

beforeEach(() => {
  document.documentElement.lang = 'de'
  callStore.status = 'idle'
  document.addEventListener('click', stopNavigation, true)
})
afterEach(() => {
  cleanup()
  callStore.status = 'idle'
  document.removeEventListener('click', stopNavigation, true)
})
// Links never navigate the test page.
const stopNavigation = (e: MouseEvent) => {
  if (e.target instanceof Element && e.target.closest('a[href]')) e.preventDefault()
}

describe('the slot declares the three TopBar parts and the overlay', () => {
  test('chips, liveCall, bell and the call picture-in-picture are all provided', () => {
    expect(slot.chips).toBeTypeOf('function')
    expect(slot.liveCall).toBeTypeOf('function')
    expect(slot.bell).toBeTypeOf('function')
    expect(slot.overlay).toBeTypeOf('function')
    // the contract the TopBar enforces below the rail breakpoint
    expect(TOPBAR_SLOT_BELOW_RAIL).toEqual({ chips: 'hidden', liveCall: 'kept', bell: 'kept' })
  })
})

describe('desktop (1280 px)', () => {
  test('the Matrix chip and the bell render; the live-call indicator only while a call runs', async () => {
    await mount(1280)
    expect(visible($('[data-topbar-slot="chips"]'))).toBe(true)
    expect($('[data-topbar-slot="chips"]')!.textContent).toContain('Chat')
    expect(visible($('[data-topbar-slot="bell"] button'))).toBe(true)
    expect($('[data-topbar-slot="liveCall"]')?.textContent ?? '').not.toContain('CALL')
    callStore.status = 'active'
    await vi.waitFor(() => expect($('[data-topbar-slot="liveCall"]')!.textContent).toContain('CALL · LIVE'))
  })

  test('the bell names itself and shows its dot only while something is unread', async () => {
    await mount(1280, 3)
    const bell = $<HTMLButtonElement>('[data-topbar-slot="bell"] button')!
    expect(bell.getAttribute('aria-label')).toBe('Benachrichtigungen, Ungelesenes vorhanden')
    expect(bell.querySelector('.dot')).not.toBeNull()
    cleanup()
    await mount(1280, 0)
    const quiet = $<HTMLButtonElement>('[data-topbar-slot="bell"] button')!
    expect(quiet.getAttribute('aria-label')).toBe('Benachrichtigungen')
    expect(quiet.querySelector('.dot')).toBeNull()
  })
})

describe('below the rail breakpoint (600 px)', () => {
  test('the chips are hidden, the live-call indicator and the bell are kept, the bell target is at least 44 px', async () => {
    await mount(600)
    callStore.status = 'active'
    await vi.waitFor(() => expect($('[data-topbar-slot="liveCall"]')!.textContent).toContain('CALL · LIVE'))
    expect(visible($('[data-topbar-slot="chips"]'))).toBe(false)
    expect(visible($('[data-topbar-slot="liveCall"]'))).toBe(true)
    const bell = $<HTMLButtonElement>('[data-topbar-slot="bell"] button')!
    expect(visible(bell)).toBe(true)
    const box = bell.getBoundingClientRect()
    expect(box.width).toBeGreaterThanOrEqual(NAV_CONTROL_SIZE.normal)
    expect(box.height).toBeGreaterThanOrEqual(NAV_CONTROL_SIZE.normal)
  })
})

describe('the column bar with a call running', () => {
  const box = (sel: string) => $(sel)!.getBoundingClientRect()

  /** Whole, inside its slot; or moved to the slot's clipped second line. A chip cut through is neither. */
  function chipState(): 'whole' | 'gone' | 'cut' {
    const slot = box('[data-topbar-slot="chips"]')
    const chip = box('[data-topbar-slot="chips"] .mx-chip')
    if (chip.top >= slot.bottom + 4) return 'gone'
    const inside = chip.left >= slot.left - 0.5 && chip.right <= slot.right + 0.5
    return inside && chip.bottom <= slot.bottom + 0.5 ? 'whole' : 'cut'
  }

  async function running(width: number, menu: 'rail' | 'expanded', instanceState: 'ready' | 'degraded') {
    document.documentElement.classList.toggle(NAV_CLASS_EXPANDED, menu === 'expanded')
    await vpage.viewport(width, 800)
    pageState.data = { counts: COUNTS, instanceState }
    callStore.status = 'active'
    render(Fixture, { props: { nav: FIXTURE_NAV, activeHref: '/members', counts: COUNTS } })
    await vi.waitFor(() => expect($('[data-topbar-slot="liveCall"] .call-live')).not.toBeNull())
    await nextFrame()
  }

  afterEach(() => document.documentElement.classList.remove(NAV_CLASS_EXPANDED))

  for (const width of [768, 850, 1024]) {
    for (const menu of ['rail', 'expanded'] as const) {
      for (const instanceState of ['ready', 'degraded'] as const) {
        test(`${width} px, menu ${menu}, instance ${instanceState}: the call is whole, no chip is cut through`, async () => {
          await running(width, menu, instanceState)
          const wrapper = box('[data-topbar-slot="liveCall"]')
          const call = box('[data-topbar-slot="liveCall"] .call-live')
          expect(call.width, 'the call chip was measured').toBeGreaterThan(50)
          expect(call.right).toBeLessThanOrEqual(wrapper.right + 0.5)
          expect(chipState()).not.toBe('cut')
          expect(box('header.topbar .logout').right).toBeLessThanOrEqual(box('header.topbar').right + 0.5)
          expect(box('header.topbar .search').width).toBeGreaterThanOrEqual(50)
          expect(box('header.topbar').height).toBeLessThan(58)
        })
      }
    }
  }

  test('768 px, menu rail, instance ready: there is room, so the chat chip is shown too', async () => {
    await running(768, 'rail', 'ready')
    expect(chipState()).toBe('whole')
  })
})

describe('the bell popover', () => {
  test('is 348 px wide on a desktop and never wider than the viewport minus 32 px on a 320 px phone', async () => {
    await mount(1280)
    await userEvent.click($('[data-topbar-slot="bell"] button')!)
    const pop = await vi.waitFor(() => {
      const el = $('[role="dialog"][aria-label="Benachrichtigungen"]')
      expect(el).not.toBeNull()
      return el!
    })
    expect(Math.round(pop.getBoundingClientRect().width)).toBe(348)
    cleanup()

    await mount(320)
    await userEvent.click($('[data-topbar-slot="bell"] button')!)
    const small = await vi.waitFor(() => {
      const el = $('[role="dialog"][aria-label="Benachrichtigungen"]')
      expect(el).not.toBeNull()
      return el!
    })
    const r = small.getBoundingClientRect()
    expect(r.width).toBeLessThanOrEqual(320 - 32 + 0.5)
    expect(r.left).toBeGreaterThanOrEqual(0)
    expect(r.right).toBeLessThanOrEqual(320 + 0.5)
  })

  test('opening it marks nothing read (no request), shows the unread chat row, and Escape closes it and returns focus', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    await mount(1280, 3)
    const bell = $<HTMLButtonElement>('[data-topbar-slot="bell"] button')!
    await userEvent.click(bell)
    await vi.waitFor(() => expect($('[role="dialog"][aria-label="Benachrichtigungen"]')).not.toBeNull())
    expect($('.ntf-row')!.textContent).toContain('3 ungelesene Nachrichten')
    expect($<HTMLAnchorElement>('.ntf-row')!.getAttribute('href')).toBe('/messages')
    expect(fetchSpy).not.toHaveBeenCalled()
    await userEvent.keyboard('{Escape}')
    await vi.waitFor(() => expect($('[role="dialog"][aria-label="Benachrichtigungen"]')).toBeNull())
    expect(document.activeElement).toBe(bell)
    fetchSpy.mockRestore()
  })
})
